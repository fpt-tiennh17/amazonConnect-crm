#!/bin/sh
# Adds the "crm-admin" service-account client (user & tenant management from the CRM) to an
# existing realm. New installs get it from realm-crm.json at first start; run this once on
# installations created before P4. Run from deploy/:
#   docker compose exec keycloak sh /opt/keycloak/data/import/setup-admin-client.sh
# The client secret is read from CRM_KEYCLOAK_ADMIN_SECRET in the container's environment.
set -eu
KC=/opt/keycloak/bin/kcadm.sh
: "${CRM_KEYCLOAK_ADMIN_SECRET:?set CRM_KEYCLOAK_ADMIN_SECRET in deploy/.env and recreate the keycloak container}"

$KC config credentials --server http://localhost:8080/auth --realm master \
  --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null

id=$($KC get clients -r crm -q clientId=crm-admin --fields id --format csv --noquotes | head -1)
if [ -z "$id" ]; then
  $KC create clients -r crm -s clientId=crm-admin -s 'name=CRM API (quản trị người dùng)' -s enabled=true \
    -s publicClient=false -s clientAuthenticatorType=client-secret -s "secret=$CRM_KEYCLOAK_ADMIN_SECRET" \
    -s standardFlowEnabled=false -s directAccessGrantsEnabled=false -s serviceAccountsEnabled=true >/dev/null
  echo "created client crm-admin"
else
  $KC update "clients/$id" -r crm -s "secret=$CRM_KEYCLOAK_ADMIN_SECRET" -s serviceAccountsEnabled=true
  echo "updated client crm-admin"
fi

$KC add-roles -r crm --uusername service-account-crm-admin --cclientid realm-management \
  --rolename manage-users --rolename view-users --rolename query-users --rolename query-groups --rolename view-realm
echo "service account roles granted"
