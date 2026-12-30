#!/bin/bash
# Bitcoin Quest: runtime service accounts for the 5 cipher roll functions.
# Run it yourself in Google Cloud Shell, only with Phil's OK, and before deploying
# those functions by name (never deploy-all). It creates the 5 accounts if missing
# and ADDS IAM bindings only. It deploys nothing, deletes nothing, and never reads
# or prints a secret value. Safe to run again: existing accounts and bindings are skipped.
#
# Usage:
#   PROJECT=bitcoin-education-archive DRY_RUN=1 bash create-cipher-runtime-sas.sh   live, print only
#   PROJECT=bitcoin-quest-staging     DRY_RUN=1 bash create-cipher-runtime-sas.sh   staging, print only
#   PROJECT=bitcoin-education-archive bash create-cipher-runtime-sas.sh             live, real run
#   PROJECT=bitcoin-quest-staging     bash create-cipher-runtime-sas.sh             staging, real run
#
# What it does, and only this, for each of the 5 accounts:
#   1. Creates the account if it is missing.
#   2. roles/iam.serviceAccountUser on the account itself, for the deployer only:
#      live rufus2-deploy@bitcoin-education-archive, staging staging-tester@bitcoin-quest-staging.
#   3. roles/datastore.user (Firestore).
#   4. roles/firebaseauth.viewer (read-only Auth) for fn-decrypt-cipher and fn-admin-mark-cipher-win.
#   5. roles/secretmanager.secretAccessor on CIPHER_ROLL_SECRET only.
set -uo pipefail

PROJECT="${PROJECT:-}"
DEPLOYER_IN="${DEPLOYER:-}"
case "$PROJECT" in
  bitcoin-education-archive|bitcoin-quest-staging) ;;
  *) echo "RESULT: FAIL. Set PROJECT to bitcoin-education-archive (live) or bitcoin-quest-staging (staging). Nothing was changed."; exit 2 ;;
esac
P="$PROJECT"
case "$P" in
  bitcoin-education-archive) DEPLOYER="rufus2-deploy@bitcoin-education-archive.iam.gserviceaccount.com" ;;
  bitcoin-quest-staging)     DEPLOYER="staging-tester@bitcoin-quest-staging.iam.gserviceaccount.com" ;;
esac
DRY_RUN="${DRY_RUN:-0}"
ERRF=/tmp/bq-cipher-sa-err.txt
FAILS=()
CREATED=0; ADDED=0; WOULD=0; SKIPPED=0

case "$DRY_RUN" in 0|1) ;; *) echo "RESULT: FAIL. DRY_RUN must be 0 or 1. Nothing was changed."; exit 2 ;; esac
if [ -n "$DEPLOYER_IN" ] && [ "$DEPLOYER_IN" != "$DEPLOYER" ] && [ "$DEPLOYER_IN" != "${DEPLOYER%%@*}" ]; then
  echo "RESULT: FAIL. The deployer is pinned to ${DEPLOYER%%@*}@${P}.iam.gserviceaccount.com. Nothing was changed."; exit 2
fi

echo "Project: $P   Deployer: $DEPLOYER   Dry run: $DRY_RUN"
if [ "$DRY_RUN" != "1" ]; then
  CUR="$(gcloud config get-value project 2>/dev/null || true)"
  if [ "$CUR" != "$P" ]; then echo "Switching Cloud Shell to project $P"; gcloud config set project "$P" >/dev/null 2>&1 || true; fi
  CUR="$(gcloud config get-value project 2>/dev/null || true)"
  if [ "$CUR" != "$P" ]; then echo "RESULT: FAIL. Cloud Shell project is '$CUR', not $P. Run: gcloud config set project $P"; exit 2; fi
fi

# account | function | extra project roles (space separated, may be empty)
ACCOUNTS="
fn-get-cipher-roll-commits|getCipherRollCommitments|
fn-get-cipher-open-proof|getCipherOpenProof|
fn-admin-list-cipher-wins|adminListCipherWins|
fn-decrypt-cipher|decryptCipher|roles/firebaseauth.viewer
fn-admin-mark-cipher-win|adminMarkCipherWinPaid|roles/firebaseauth.viewer
"
ROLES="roles/datastore.user"
SECRET="CIPHER_ROLL_SECRET"

sa_exists() { gcloud iam service-accounts describe "$1" --project "$P" >/dev/null 2>&1; }
secret_exists() { gcloud secrets describe "$SECRET" --project "$P" >/dev/null 2>&1; }
has_project_role() { # member role
  gcloud projects get-iam-policy "$P" --format=json 2>/dev/null | python3 -c 'import json,sys
d=json.load(sys.stdin); m=sys.argv[1]; r=sys.argv[2]
sys.exit(0 if any(b.get("role")==r and m in b.get("members",[]) and not b.get("condition") for b in d.get("bindings",[])) else 1)' "$1" "$2"
}
has_sa_role() { # sa-email member role
  gcloud iam service-accounts get-iam-policy "$1" --project "$P" --format=json 2>/dev/null | python3 -c 'import json,sys
d=json.load(sys.stdin); m=sys.argv[1]; r=sys.argv[2]
sys.exit(0 if any(b.get("role")==r and m in b.get("members",[]) and not b.get("condition") for b in d.get("bindings",[])) else 1)' "$2" "$3"
}
has_secret_role() { # member
  gcloud secrets get-iam-policy "$SECRET" --project "$P" --format=json 2>/dev/null | python3 -c 'import json,sys
d=json.load(sys.stdin); m=sys.argv[1]
sys.exit(0 if any(b.get("role")=="roles/secretmanager.secretAccessor" and m in b.get("members",[]) and not b.get("condition") for b in d.get("bindings",[])) else 1)' "$1"
}

echo
echo "== 1. The 5 cipher runtime service accounts (create if missing)"
while IFS='|' read -r id fn extra; do
  [ -n "$id" ] || continue
  email="$id@$P.iam.gserviceaccount.com"
  if sa_exists "$email"; then echo "  skip    $id: already exists"; SKIPPED=$((SKIPPED+1)); continue; fi
  if [ "$DRY_RUN" = "1" ]; then echo "  would create  $id ($fn)"; WOULD=$((WOULD+1)); continue; fi
  if gcloud iam service-accounts create "$id" --project "$P" --display-name "BQ runtime $fn" --description "Runtime SA for Cloud Function $fn only" >/dev/null 2>"$ERRF"; then
    for t in 1 2 3 4 5 6; do sa_exists "$email" && break; sleep 5; done
    echo "  created $id ($fn)"; CREATED=$((CREATED+1))
  else
    echo "  FAIL    $id: could not create"; sed 's/^/      /' "$ERRF"; FAILS+=("create $id")
  fi
done <<< "$ACCOUNTS"

# add_binding KIND ROLE ACCOUNT ; KIND: project | deployer | secret
add_binding() {
  local kind="$1" role="$2" id="$3"
  local email="$id@$P.iam.gserviceaccount.com" member="serviceAccount:$id@$P.iam.gserviceaccount.com"
  local label="$id: $role"
  [ "$kind" = "deployer" ] && label="$id: $role for deployer"
  [ "$kind" = "secret" ] && label="$id: $role on $SECRET"
  if ! sa_exists "$email"; then
    if [ "$DRY_RUN" = "1" ]; then echo "  would add  $label (after the account is created)"; WOULD=$((WOULD+1)); return; fi
    echo "  FAIL    $label: account not found"; FAILS+=("$label: account not found"); return
  fi
  if [ "$kind" = "secret" ] && ! secret_exists; then
    if [ "$DRY_RUN" = "1" ]; then echo "  would add  $label (after $SECRET is created)"; WOULD=$((WOULD+1)); return; fi
    echo "  FAIL    $label: secret $SECRET not found"; FAILS+=("$label: secret not found"); return
  fi
  local has=1
  case "$kind" in
    project)  has_project_role "$member" "$role" && has=0 ;;
    deployer) has_sa_role "$email" "serviceAccount:$DEPLOYER" "$role" && has=0 ;;
    secret)   has_secret_role "$member" && has=0 ;;
  esac
  if [ "$has" = "0" ]; then echo "  skip    $label: already set"; SKIPPED=$((SKIPPED+1)); return; fi
  if [ "$DRY_RUN" = "1" ]; then echo "  would add  $label"; WOULD=$((WOULD+1)); return; fi
  local ok=1
  case "$kind" in
    project)  gcloud projects add-iam-policy-binding "$P" --member "$member" --role "$role" --condition=None >/dev/null 2>"$ERRF" && ok=0 ;;
    deployer) gcloud iam service-accounts add-iam-policy-binding "$email" --project "$P" --member "serviceAccount:$DEPLOYER" --role "$role" --condition=None >/dev/null 2>"$ERRF" && ok=0 ;;
    secret)   gcloud secrets add-iam-policy-binding "$SECRET" --project "$P" --member "$member" --role "$role" --condition=None >/dev/null 2>"$ERRF" && ok=0 ;;
  esac
  if [ "$ok" = "0" ]; then echo "  added   $label"; ADDED=$((ADDED+1))
  else echo "  FAIL    $label"; sed 's/^/      /' "$ERRF"; FAILS+=("$label"); fi
}

echo
echo "== 2. Deployer can act as each account (roles/iam.serviceAccountUser on the account)"
while IFS='|' read -r id fn extra; do
  [ -n "$id" ] || continue
  add_binding deployer roles/iam.serviceAccountUser "$id"
done <<< "$ACCOUNTS"

echo
echo "== 3. Firestore (roles/datastore.user), plus read-only Auth (roles/firebaseauth.viewer) where listed"
while IFS='|' read -r id fn extra; do
  [ -n "$id" ] || continue
  for r in $ROLES $extra; do add_binding project "$r" "$id"; done
done <<< "$ACCOUNTS"

echo
echo "== 4. roles/secretmanager.secretAccessor on $SECRET only"
while IFS='|' read -r id fn extra; do
  [ -n "$id" ] || continue
  add_binding secret roles/secretmanager.secretAccessor "$id"
done <<< "$ACCOUNTS"

echo
echo "================ VERIFICATION ================"
MISS=0
check() { # label result
  if [ "$2" = "0" ]; then echo "  OK      $1"; else echo "  MISSING $1"; MISS=$((MISS+1)); fi
}
while IFS='|' read -r id fn extra; do
  [ -n "$id" ] || continue
  email="$id@$P.iam.gserviceaccount.com"; member="serviceAccount:$email"
  r=1; sa_exists "$email" && r=0; check "$id: account exists" "$r"
  r=1; has_sa_role "$email" "serviceAccount:$DEPLOYER" roles/iam.serviceAccountUser && r=0; check "$id: deployer serviceAccountUser" "$r"
  for x in $ROLES $extra; do r=1; has_project_role "$member" "$x" && r=0; check "$id: $x" "$r"; done
  r=1; has_secret_role "$member" && r=0; check "$id: secretAccessor on $SECRET" "$r"
done <<< "$ACCOUNTS"
r=1; has_project_role "serviceAccount:fn-decrypt-cipher@$P.iam.gserviceaccount.com" roles/firebaseauth.admin && r=0
if [ "$r" = "0" ]; then echo "  NOTE    fn-decrypt-cipher also has roles/firebaseauth.admin; remove it by hand if it was granted earlier."; fi

echo
if [ "$DRY_RUN" = "1" ]; then
  if [ "${#FAILS[@]}" = "0" ]; then
    echo "RESULT: DRY RUN OK. Nothing was changed. Would create or add $WOULD item(s) shown as 'would' above; $SKIPPED already set; $MISS verification line(s) not yet in place."
  else
    echo "RESULT: DRY RUN FAIL. ${#FAILS[@]} error(s). Nothing was changed."
  fi
elif [ "${#FAILS[@]}" = "0" ] && [ "$MISS" = "0" ]; then
  echo "RESULT: OK. Project $P. Created $CREATED account(s), added $ADDED binding(s), $SKIPPED already set, 0 missing."
else
  for f in "${FAILS[@]}"; do echo "  - $f"; done
  echo "RESULT: FAIL. ${#FAILS[@]} error(s), $MISS missing item(s). Running the script again is safe."
  exit 1
fi
