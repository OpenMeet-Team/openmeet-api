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
 *   1 req/s usage policy. Falls back to per-pod spacing if Redis is down.
 * - Definitive outcomes are cached in Redis by normalized address, misses
 *   included, so a recurring address never walks the retry chain twice.
 *   Transient failures (429, timeout, 5xx, network) are not cached.
 * - Pending jobs are keyed by tenant+event: a second enqueue for the same
 *   event replaces the address rather than adding a job.
 * - The queue is in memory and bounded. Jobs pending at shutdown are lost;
 *   the event's next update re-enqueues it (no coordinates are stored yet).
 */
@Injectable()
export class IntegrationGeocodingService implements OnModuleDestroy {
  private readonly logger = new Logger(IntegrationGeocodingService.name);

  static readonly MIN_INTERVAL_MS = 1100;
  static readonly REQUEST_TIMEOUT_MS = 5000;
  static readonly MAX_PENDING = 1000;
  static readonly HIT_TTL_SECONDS = 30 * 24 * 60 * 60;
  static readonly MISS_TTL_SECONDS = 24 * 60 * 60;
  /** Give up on the shared slot after this long and use local spacing. */
  static readonly SLOT_WAIT_LIMIT_MS = 30_000;
  static readonly SLOT_POLL_MS = 200;
  static readonly SLOT_KEY = 'geocode:nominatim:slot';
  static readonly CACHE_PREFIX = 'geocode:v1:';

  private readonly pending = new Map<string, GeocodeJob>();
  private draining = false;
  private drainPromise: Promise<void> = Promise.resolve();
  private stopped = false;
  private lastLocalRequestAt = 0;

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
      const address = job.address?.trim();
      if (this.stopped || !address) return;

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
      this.pending.set(key, { ...job, address });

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

      let data: Array<{ lat: string; lon: string }>;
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

      if (Array.isArray(data) && data.length > 0) {
        const lat = parseFloat(data[0].lat);
        const lon = parseFloat(data[0].lon);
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
   * applies too, and alone when Redis is unavailable.
   */
  private async waitForSlot(): Promise<void> {
    const sinceLast = Date.now() - this.lastLocalRequestAt;
    if (sinceLast < IntegrationGeocodingService.MIN_INTERVAL_MS) {
      await this.sleep(IntegrationGeocodingService.MIN_INTERVAL_MS - sinceLast);
    }

    if (this.cache.isConnected()) {
      const deadline =
        Date.now() + IntegrationGeocodingService.SLOT_WAIT_LIMIT_MS;
      let acquired = false;
      while (!this.stopped && Date.now() < deadline) {
        acquired = await this.cache.acquireLock(
          IntegrationGeocodingService.SLOT_KEY,
          IntegrationGeocodingService.MIN_INTERVAL_MS,
        );
        if (acquired) break;
        await this.sleep(IntegrationGeocodingService.SLOT_POLL_MS);
      }
      if (!acquired && !this.stopped) {
        this.logger.warn(
          'Could not acquire the shared geocoding slot; falling back to per-pod spacing',
        );
      }
    }

    this.lastLocalRequestAt = Date.now();
  }

  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
