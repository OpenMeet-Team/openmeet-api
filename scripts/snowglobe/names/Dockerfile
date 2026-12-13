# DNS for the sealed test network (docker-compose.snowglobe.yml). Every name under SG_DOMAIN
# answers the gateway's address, and no other name is answered at all, so nothing on the public
# internet resolves. The API runs in this container's network namespace. Modelled on Snowglobe's
# own stack/https/dns.
FROM alpine:3.22
RUN apk add --no-cache dnsmasq curl iproute2
COPY names.sh /names.sh
ENTRYPOINT ["/bin/sh", "/names.sh"]
