import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import axios from 'axios';
import { createHash } from 'crypto';
import { TenantConnectionService } from '../../tenant/tenant.service';
import { ElastiCacheService } from '../../elasticache/elasticache.service';
import { EventEntity } from '../infrastructure/persistence/relational/entities/event.entity';

export interface GeocodeJob {
  tenantId: string;
  eventId: number;
  address: string;
}

type Coords = { lat: number; lon: number };
type CachedResult = Coords | { miss: true };

/**
 * Geocodes ingested event addresses in the background, off the request path.
 *
 * POST /api/integration/events used to await Nominatim inline: 1.1s of
 * rate-limit sleep per attempt, one attempt per comma-stripped variant, so a
 * long address held the firehose ingest request for 5-10s (SlowAPIResponse,
 * area=integration). The ingest now saves the row, enqueues a job here and
 * returns; this worker applies lat/lon afterwards as a targeted update.
 *
 * - One job at a time per pod, and at most one Nominatim request per
 *   MIN_INTERVAL_MS across all pods (a Redis slot key), per Nominatim's
 *   1 req/s usage policy. Falls back to per-pod spacing if Redis is down or
 *   unhealthy (so N pods then send up to N req/s).
 * - Definitive outcomes are cached in Redis by normalized address, misses
 *   included, so a recurring address never walks the retry chain twice.
 *   Transient failures (429, timeout, 5xx, network) are not cached.
 * - Pending jobs are keyed by tenant+event: a second enqueue for the same
 *   event replaces the address rather than adding a job.
 * - The queue is in memory and bounded. Jobs dropped when full or pending at
 *   shutdown are lost: the event stays without coordinates until a later
 *   update re-sends it. Nothing sweeps for those yet.
 */
@Injectable()
export class IntegrationGeocodingService implements OnModuleDestroy {
  private readonly logger = new Logger(IntegrationGeocodingService.name);

  static readonly MIN_INTERVAL_MS = 1100;
  static readonly REQUEST_TIMEOUT_MS = 5000;
  static readonly MAX_PENDING = 1000;
  static readonly HIT_TTL_SECONDS = 30 * 24 * 60 * 60;
  static readonly MISS_TTL_SECONDS = 24 * 60 * 60;
  static readonly SLOT_POLL_MS = 200;
  /**
   * Slot attempts before treating Redis as unhealthy (~5s of polling: a
   * healthy holder releases within MIN_INTERVAL_MS, two pods within ~2.2s).
   */
  static readonly SLOT_MAX_ATTEMPTS = 25;
  /** Per-attempt cap: redis v4 queues commands while reconnecting. */
  static readonly SLOT_CALL_TIMEOUT_MS = 1000;
  /** After a failed slot wait, use per-pod spacing alone for this long. */
  static readonly SLOT_BYPASS_MS = 60_000;
  static readonly SLOT_KEY = 'geocode:nominatim:slot';
  static readonly CACHE_PREFIX = 'geocode:v1:';

  private readonly pending = new Map<string, GeocodeJob>();
  private draining = false;
  private drainPromise: Promise<void> = Promise.resolve();
  private stopped = false;
  private lastLocalRequestAt = 0;
  private slotBypassUntil = 0;

  constructor(
    private readonly tenantService: TenantConnectionService,
    private readonly cache: ElastiCacheService,
  ) {}

  /**
   * Queue an event's address for geocoding. Synchronous and never throws:
   * callers on the request path must not wait on or fail from geocoding.
   */
  enqueue(job: GeocodeJob): void {
    try {
      if (this.stopped || !job.address?.trim()) return;

      const key = `${job.tenantId}:${job.eventId}`;
      if (
        !this.pending.has(key) &&
        this.pending.size >= IntegrationGeocodingService.MAX_PENDING
      ) {
        this.logger.warn(
          `Geocode queue full (${this.pending.size}); dropping event ${job.eventId} (tenant ${job.tenantId})`,
        );
        return;
      }
      // The address is kept exactly as stored in event.location: it guards
      // the final UPDATE, which must match the column byte for byte.
      this.pending.set(key, { ...job });

      if (!this.draining) {
        this.draining = true;
        this.drainPromise = this.drain();
      }
    } catch (error) {
      this.logger.warn(`Failed to enqueue geocode job: ${error.message}`);
    }
  }

  /** Resolves once the queue is empty. For tests and shutdown. */
  whenIdle(): Promise<void> {
    return this.drainPromise;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.pending.size > 0) {
      this.logger.warn(
        `Shutting down with ${this.pending.size} geocode job(s) pending; they will be retried on the events' next update`,
      );
    }
    this.pending.clear();
  }

  private async drain(): Promise<void> {
    try {
      while (!this.stopped && this.pending.size > 0) {
        const [key, job] = this.pending.entries().next().value as [
          string,
          GeocodeJob,
        ];
        this.pending.delete(key);
        try {
          await this.process(job);
        } catch (error) {
          this.logger.warn(
            `Geocode job failed for event ${job.eventId} (tenant ${job.tenantId}): ${error.message}`,
          );
        }
      }
    } finally {
      // Cleared synchronously with the loop's exit, so an enqueue arriving
      // after this point always starts a new drain.
      this.draining = false;
    }
  }

  private async process(job: GeocodeJob): Promise<void> {
    const coords = await this.lookup(job.address);
    if (!coords) return;

    const connection = await this.tenantService.getTenantConnection(
      job.tenantId,
    );
    const repository = connection.getRepository(EventEntity);
    // Only if the address is still the one we geocoded: a later update may
    // have changed it while this job waited. updatedAt is kept as-is because
    // derived coordinates are not an edit; bumping it would make the atproto
    // sync scheduler treat an OpenMeet-native event as changed and republish.
    const result = await repository
      .createQueryBuilder()
      .update(EventEntity)
      .set({ lat: coords.lat, lon: coords.lon, updatedAt: () => '"updatedAt"' })
      .where('id = :id', { id: job.eventId })
      .andWhere('location = :address', { address: job.address })
      .execute();

    if (result?.affected === 0) {
      this.logger.debug(
        `Event ${job.eventId} (tenant ${job.tenantId}) changed address or was removed before geocoding finished; coordinates not applied`,
      );
    }
  }

  /** Cached lookup; null when the address can't be geocoded right now. */
  private async lookup(address: string): Promise<Coords | null> {
    const key = IntegrationGeocodingService.cacheKey(address);
    const cached = await this.cache.get<CachedResult>(key);
    if (cached) {
      return 'miss' in cached ? null : cached;
    }

    const { coords, definitive } = await this.geocode(address);
    if (definitive) {
      await this.cache.set(
        key,
        coords ?? { miss: true },
        coords
          ? IntegrationGeocodingService.HIT_TTL_SECONDS
          : IntegrationGeocodingService.MISS_TTL_SECONDS,
      );
    }
    return coords;
  }

  static cacheKey(address: string): string {
    const normalized = address.trim().replace(/\s+/g, ' ').toLowerCase();
    return (
      IntegrationGeocodingService.CACHE_PREFIX +
      createHash('sha256').update(normalized).digest('hex')
    );
  }

  /**
   * Query Nominatim, dropping the text up to the first comma after each empty
   * result. Stops at the first error: errors are about Nominatim or the
   * network, not the address, so shorter variants would fail the same way.
   */
  private async geocode(
    address: string,
  ): Promise<{ coords: Coords | null; definitive: boolean }> {
    let current = address.trim();

    while (current && !this.stopped) {
      await this.waitForSlot();
      this.logger.debug(`Attempting to geocode: ${current}`);

      let data: unknown;
      try {
        const response = await axios.get(
          `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(current)}&format=json&limit=1`,
          {
            headers: { 'User-Agent': 'OpenMeet/1.0 (https://openmeet.net)' },
            timeout: IntegrationGeocodingService.REQUEST_TIMEOUT_MS,
          },
        );
        data = response.data;
      } catch (error) {
        this.logger.warn(`Error geocoding "${current}": ${error.message}`);
        return { coords: null, definitive: false };
      }

      if (!Array.isArray(data)) {
        // A 200 that isn't Nominatim's JSON array (block or proxy page) says
        // nothing about the address: treat it like an error, don't cache.
        this.logger.warn(
          `Unexpected geocoding response for "${current}"; not caching`,
        );
        return { coords: null, definitive: false };
      }

      if (data.length > 0) {
        const lat = parseFloat(data[0]?.lat);
        const lon = parseFloat(data[0]?.lon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          this.logger.debug(
            `Successfully geocoded "${current}" to lat: ${lat}, lon: ${lon}`,
          );
          return { coords: { lat, lon }, definitive: true };
        }
      }

      const commaIndex = current.indexOf(',');
      if (commaIndex === -1) break;
      current = current.substring(commaIndex + 1).trim();
      this.logger.debug(
        `Geocoding found nothing, retrying with shorter address: ${current}`,
      );
    }

    if (this.stopped) return { coords: null, definitive: false };
    this.logger.debug(
      `No geocoding results found for any variation of address: ${address}`,
    );
    return { coords: null, definitive: true };
  }

  /**
   * Wait for the right to send one Nominatim request. The shared slot is a
   * Redis key set with NX and a MIN_INTERVAL_MS expiry and never released,
   * so across all pods at most one holder exists per interval. Local spacing
   * applies too, and alone when Redis is unavailable. A Redis that is
   * connected but failing (acquireLock swallows errors and returns false) or
   * hanging costs at most SLOT_MAX_ATTEMPTS polls, then is bypassed for
   * SLOT_BYPASS_MS.
   */
  private async waitForSlot(): Promise<void> {
    const sinceLast = Date.now() - this.lastLocalRequestAt;
    if (sinceLast < IntegrationGeocodingService.MIN_INTERVAL_MS) {
      await this.sleep(IntegrationGeocodingService.MIN_INTERVAL_MS - sinceLast);
    }

    if (this.cache.isConnected() && Date.now() >= this.slotBypassUntil) {
      let acquired = false;
      for (
        let attempt = 0;
        !this.stopped &&
        attempt < IntegrationGeocodingService.SLOT_MAX_ATTEMPTS;
        attempt++
      ) {
        acquired = await this.tryAcquireSlot();
        if (acquired) break;
        await this.sleep(IntegrationGeocodingService.SLOT_POLL_MS);
      }
      if (!acquired && !this.stopped) {
        this.slotBypassUntil =
          Date.now() + IntegrationGeocodingService.SLOT_BYPASS_MS;
        this.logger.warn(
          `Could not acquire the shared geocoding slot; using per-pod spacing for ${IntegrationGeocodingService.SLOT_BYPASS_MS / 1000}s`,
        );
      }
    }

    this.lastLocalRequestAt = Date.now();
  }

  private tryAcquireSlot(): Promise<boolean> {
    return Promise.race([
      this.cache
        .acquireLock(
          IntegrationGeocodingService.SLOT_KEY,
          IntegrationGeocodingService.MIN_INTERVAL_MS,
        )
        .catch(() => false),
      this.sleep(IntegrationGeocodingService.SLOT_CALL_TIMEOUT_MS).then(
        () => false,
      ),
    ]);
  }

  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
