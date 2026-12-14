# Keycloak with the Canton realm baked in. Realm import substitutes ${...} from the container's
# environment, so the file holds the shape and the env file holds the secrets. Import runs once:
# an existing realm is left alone on restart.
# Pinned: the 26.4 tag stopped at 26.4.7, short of the fix for CVE-2026-18963 (reset-credentials
# takeover, fixed in 26.4.15, 26.6.6 and 26.7.2; only 26.7.2+ are published as images).
FROM quay.io/keycloak/keycloak:26.8.2
ENV KC_DB=postgres KC_HTTP_RELATIVE_PATH=/auth KC_HEALTH_ENABLED=true
COPY realm.json /opt/keycloak/data/import/canton.json
RUN /opt/keycloak/bin/kc.sh build
ENTRYPOINT ["/opt/keycloak/bin/kc.sh", "start", "--optimized", "--import-realm"]
