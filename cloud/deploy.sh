#!/usr/bin/env bash
#
# Deploy the Cranium firmware console, or update it. Safe to run again at any time.
#
#   AWS_PROFILE=<profile> cloud/deploy.sh [--replace-signing-key] [Parameter=Value ...]
#
# The profile and the Region come from AWS_PROFILE and AWS_REGION (default us-east-1).
# Optional arguments set template parameters: SlotSize, LoadAddress, IotLogLevel,
# UserPoolDeletionProtection, RestrictIotLoggingTrust, ConsoleDomainName,
# ConsoleCertificateArn, HomeDomainName, HomeCertificateArn, CustomerDomainName,
# CustomerCertificateArn and CustomerSelfSignUp (docs/customer-site.md), and MemfaultChunksHost,
# MemfaultOrgSlug and MemfaultProjectSlug (docs/memfault.md). A parameter that is not given keeps
# its current value.
#
# Memfault (docs/memfault.md). If ~/.cranium/memfault_project_key exists, the key in it is
# stored in the stack's secret (output MemfaultProjectKeyArn), where only the forwarder can
# read it. It is never printed and never a parameter. Without the file the forwarder drops
# the boards' chunks, and the boards keep them. If ~/.cranium/memfault_org_token exists, the
# token in it is stored the same way in the secret of output MemfaultOrgTokenArn, which only
# the console's API reads, to show what Memfault knows; without it the console says so. The slugs for the link to a board in
# Memfault are not secrets: MemfaultOrgSlug and MemfaultProjectSlug, from the arguments,
# else from MEMFAULT_ORG_SLUG and MEMFAULT_PROJECT_SLUG, else from ~/.cranium/memfault.json
# ({"org": "...", "project": "..."}). With none of them they keep their current values.
#
# Board setup's Wi-Fi defaults (docs/new-board-setup.md, "The Wi-Fi defaults"). If
# ~/.cranium/wifi_secrets.h exists (tools/cranium_secrets.py wifi), its network is stored as JSON in the
# stack's secret of output WifiDefaultsArn, which only the console's API reads, for release
# managers. ~/.cranium/wifi_defaults.json, the same JSON, is taken first: the deployment from
# GitHub Actions writes it from the repository secret WIFI_DEFAULTS_JSON. Never printed, never a
# parameter; without either file the stored one stays as it is.
#
# The console accepts only images signed with the key in firmware/keys/fw_signing_pub.pem.
# Once it is deployed, a run that finds another key in that file stops and shows both
# fingerprints. --replace-signing-key says that the key was replaced on purpose.
#
# The stack records which git commit it was built from and whether the files that go into
# it matched that commit, in its outputs DeployedCommit and DeployedTree and in the
# description of both functions. A run that finds changes outside any commit says so and
# goes on: what it must not do is leave no trace of it.
#
# Needs the AWS CLI v2, Node.js 22 and openssl. Everything this script writes goes to
# cloud/.deploy/, which git ignores.

set -euo pipefail

CLOUD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$CLOUD_DIR")"
DEPLOY_DIR="$CLOUD_DIR/.deploy"
SIGNING_KEY_FILE="$REPO_DIR/firmware/keys/fw_signing_pub.pem"
# The changelogs, as a pathspec: it matches the seven of RELEASE_CHANGELOGS in web/build-versions.mjs.
CHANGELOGS='*CHANGELOG*.md'
# What this script writes from the commit for the package (web/build-history.mjs and web/build-versions.mjs).
GENERATED=(cloud/web/src/site/assets/history.json cloud/web/src/site/assets/versions.json cloud/api/src/versions.json
  cloud/web/src/site/assets/release-notes.json)
# git takes more than the checkout from the environment: where the repository is (a GIT_DIR or GIT_WORK_TREE that a
# hook sets) and more config (GIT_CONFIG_COUNT). And a replace ref or a grafts file makes one commit stand in for
# another, so that a commit on neither branch looks like one of prod and main. None of them is used here: the grafts
# file is one that cannot exist, as /dev/null is no folder (with /dev/null itself, git prints a hint at every call).
while read -r variable; do unset "$variable"; done < <(git rev-parse --local-env-vars 2> /dev/null)
# Nor the ones that change what a pathspec matches: with GIT_LITERAL_PATHSPECS, GIT_GLOB_PATHSPECS or
# GIT_NOGLOB_PATHSPECS, '*CHANGELOG*.md' matches no changelog in a folder, so the changelogs went unchecked.
unset GIT_LITERAL_PATHSPECS GIT_GLOB_PATHSPECS GIT_NOGLOB_PATHSPECS GIT_ICASE_PATHSPECS
export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null/none
# Nor a hook or an fsmonitor: each runs a command that is in no commit, with the deploy's AWS profile in its
# environment, and core.hooksPath can name a folder no check looks at (a main clone's own .githooks/, say).
export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null \
  GIT_CONFIG_KEY_1=core.fsmonitor GIT_CONFIG_VALUE_1=false
# The repository whose prod and main count and where prod is pushed, GitHub's, by the names a clone gives it.
ORIGIN_URLS=(git@github.com:ese5180/f26-t07-the-cranium.git https://github.com/ese5180/f26-t07-the-cranium.git
  https://github.com/ese5180/f26-t07-the-cranium)
BOOTSTRAP_STACK=cranium-ota-bootstrap
STACK=cranium-ota
# The log group AWS IoT writes to. The name is AWS IoT's, one per account and Region.
IOT_LOG_GROUP=AWSIotLogsV2
IOT_LOG_RETENTION_DAYS=90
WORK=""
# The commit check_prod passed, for still_checked, and what had been deployed by then, for its message.
PROD_CHECKED=""
DEPLOYED_SO_FAR="nothing was deployed"

export AWS_REGION="${AWS_REGION:-us-east-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""

# die <message> [further lines ...]
die() {
  printf 'error: %s\n' "$1" >&2
  shift
  if [ $# -gt 0 ]; then
    printf '       %s\n' "$@" >&2
  fi
  exit 1
}

step() {
  printf '\n== %s\n' "$*"
}

# The comment block at the top of this file.
usage() {
  sed -n '2,/^$/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

check_tools() {
  local version major
  command -v aws > /dev/null || die "the AWS CLI is not installed"
  version="$(aws --version 2>&1)"
  case "$version" in
    aws-cli/2.*) ;;
    *) die "the AWS CLI v2 is needed (found: $version)" ;;
  esac
  command -v node > /dev/null || die "Node.js is not installed"
  major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 22 ] || die "Node.js 22 or newer is needed (found $(node --version))"
  command -v openssl > /dev/null || die "openssl is not installed"
  command -v base64 > /dev/null || die "base64 is not installed"
  command -v docker > /dev/null || die "Docker is needed to publish the on-demand Pi OS builder image"
}

# The full id of the commit that is checked out, or "unknown" outside a git checkout. A copy with no .git of
# its own, or with a .git that is no checkout, is "unknown" too, even inside another checkout, whose commit is
# not the one deployed.
source_commit() {
  [ -e "$REPO_DIR/.git" ] && [ -z "$(git -C "$REPO_DIR" rev-parse --show-prefix 2> /dev/null)" ] ||
    { printf 'unknown\n'; return 0; }
  git -C "$REPO_DIR" rev-parse --verify --quiet HEAD 2> /dev/null || printf 'unknown\n'
}

# The files that end up in the stack and differ from that commit, one per line. Ignored
# files count, because the package contains them, and new files even with git set to hide
# untracked files (status.showUntrackedFiles=no). Only what is deployed is looked at: the
# firmware and the tools change all the time and are no part of the console. The history
# file, the two versions files and the release notes are the exception, because this script
# writes them from the commits and the changelogs themselves. So what it writes them from
# counts instead: cloud/VERSION and the changelogs, which web/build-versions.mjs reads from
# this checkout for the console's notes and GET /api/apps. The golden image's key counts
# too, as a stack parameter. And so does a file git was told not to look at (hidden_files), and one whose
# bytes are not what git has for it although git status says nothing (changed_bytes).
# --no-optional-locks: somebody else may be working in this checkout.
source_changes() {
  git --no-optional-locks -C "$REPO_DIR" status --porcelain --ignored --untracked-files=all -- \
    cloud/api/src cloud/web/src cloud/infra cloud/pi-os-builder firmware/keys/fw_signing_pub.pem \
    ':(exclude)cloud/web/src/site/assets/history.json' \
    ':(exclude)cloud/web/src/site/assets/versions.json' ':(exclude)cloud/api/src/versions.json' \
    ':(exclude)cloud/web/src/site/assets/release-notes.json' || return 1
  # Not --ignored here: the changelogs in node_modules/ match the pattern as well.
  git --no-optional-locks -C "$REPO_DIR" status --porcelain --untracked-files=all -- \
    cloud/VERSION firmware/keys/golden_promote_pub.pem "$CHANGELOGS" || return 1
  hidden_files cloud/api/src cloud/web/src cloud/infra cloud/pi-os-builder cloud/VERSION firmware/keys "$CHANGELOGS" || return 1
  changed_bytes cloud/api/src cloud/web/src cloud/infra cloud/pi-os-builder cloud/VERSION firmware/keys "$CHANGELOGS"
}

# hidden_files PATH...: the files there that git was told not to look at, one per line. git status says
# nothing of a file marked --assume-unchanged or --skip-worktree (as a sparse checkout marks the files it
# leaves out), however it differs from the commit. ls-files -v shows those in lower case or as S, as
# scripts/release/github-release.sh checks too.
hidden_files() {
  local listing
  listing="$(git --no-optional-locks -C "$REPO_DIR" ls-files -v -- "$@")" || return 1
  grep '^[a-zS]' <<< "$listing" || true
}

# changed_bytes PATH...: the files there whose bytes on disk are not the blob git has for them, one per line. git
# status goes by the index's stat data and an fsmonitor, which config can bend: an fsmonitor that has missed an edit,
# core.checkStat=minimal with core.trustctime=false and an edit that keeps the size and puts the mtime back, or a
# clean filter, and it says nothing. So each file is hashed itself, with no filter: all in one hash-object, and one
# at a time when that stops at a file it cannot read (one that is gone).
changed_bytes() {
  local listing hashes blob file
  listing="$(git --no-optional-locks -C "$REPO_DIR" ls-files --format='%(objectname) %(path)' -- "$@")" || return 1
  [ -n "$listing" ] || return 0
  if hashes="$(cut -d ' ' -f 2- <<< "$listing" |
    git -C "$REPO_DIR" hash-object --no-filters --stdin-paths 2> /dev/null)"; then
    paste -d ' ' <(printf '%s\n' "$hashes") <(printf '%s\n' "$listing") |
      awk '$1 != $2 { sub(/^[^ ]+ [^ ]+ /, ""); print }'
    return 0
  fi
  while read -r blob file; do
    [ "$(git -C "$REPO_DIR" hash-object --no-filters -- "$file" 2> /dev/null)" = "$blob" ] || printf '%s\n' "$file"
  done <<< "$listing"
}

# prod_changes: what check_prod refuses, one per line. What source_changes lists, and anything else in cloud/ that
# is not as committed, by git status, by its bytes and by its index entry: deploy.sh itself, and the scripts that
# write the JSON that is packaged. And the ignored files in cloud/ (ignored_files).
prod_changes() {
  {
    git --no-optional-locks -C "$REPO_DIR" status --porcelain --untracked-files=all -- \
      cloud firmware/keys "$CHANGELOGS" && source_changes && changed_bytes cloud firmware/keys "$CHANGELOGS" &&
      index_changes && ignored_files
  } | sort -u
}

# ignored_files: the ignored files in cloud/, one per line, apart from cloud/.deploy/ and the JSON this script writes
# (GENERATED), each a file. Not only what is packaged counts: the tests run every test file node --test finds, with
# the deploy's AWS profile in their environment, and the root .gitignore hides cloud/api/build/x.test.mjs, say.
ignored_files() {
  local listing path
  listing="$(git --no-optional-locks -C "$REPO_DIR" ls-files --others --ignored --exclude-standard --directory \
    -- cloud)" || return 1
  for path in cloud/.deploy/ "${GENERATED[@]}"; do listing="$(grep -vxF -- "$path" <<< "$listing" || true)"; done
  [ -z "$listing" ] || printf '%s\n' "$listing"
}

# remove_generated: removes the JSON this script writes, or stops. It is in no check, as it is written from the commit,
# and a failure to write a file leaves none, so that its page says it has none. So one left from an earlier run or put
# there by hand goes first, and so does a folder in the place of one: it would hold files that no check sees (a test,
# say), and it stops build-versions.mjs before it removes the others.
remove_generated() {
  local path
  for path in "${GENERATED[@]}"; do
    if [ -d "$REPO_DIR/$path" ] && [ ! -L "$REPO_DIR/$path" ]; then
      die "$path is a directory, so refusing to remove it; $DEPLOYED_SO_FAR"
    fi
  done
  for path in "${GENERATED[@]}"; do
    rm -f -- "$REPO_DIR/$path" ||
      die "could not remove $path, so $DEPLOYED_SO_FAR"
  done
}

# index_changes: the files in cloud/, firmware/keys/ or a changelog whose index entry is not the commit's, one per
# line. git status (and git diff --cached, and git reset --hard) compares the index with the commit through the
# index's cache-tree, which can say that a folder is the commit's whatever its entries are, and changed_bytes
# compares the files with the index. So the entries themselves are compared with the commit's.
index_changes() {
  local tree index
  tree="$(git --no-optional-locks -C "$REPO_DIR" ls-tree -r --full-tree \
    --format='%(objectmode) %(objectname) %(path)' HEAD)" || return 1
  index="$(git --no-optional-locks -C "$REPO_DIR" ls-files --format='%(objectmode) %(objectname) %(path)')" || return 1
  LC_ALL=C comm -3 <(LC_ALL=C sort <<< "$tree") <(LC_ALL=C sort <<< "$index") | sed 's/^[^ ]* [^ ]* //' |
    { grep -E '^"?(cloud/|firmware/keys/)|CHANGELOG.*\.md"?$' || true; }
}

# Things that would otherwise fail halfway through, checked before anything changes.
check_sources() {
  local entry unreadable
  [ -f "$SIGNING_KEY_FILE" ] || die "firmware/keys/fw_signing_pub.pem is missing"
  # The file is committed to a public repository and becomes a stack parameter: it
  # may hold the public half only.
  if grep -q 'PRIVATE KEY' "$SIGNING_KEY_FILE"; then
    die "firmware/keys/fw_signing_pub.pem contains a PRIVATE key." \
      "Only the public half belongs there. Treat that key as exposed and replace it."
  fi
  for entry in api/src/index.mjs web/src/server.mjs; do
    [ -f "$CLOUD_DIR/$entry" ] || die "cloud/$entry is missing"
  done
  # The package keeps each file's permission bits, and Lambda reads the code as
  # another user: a file that only its owner can read fails when the function starts.
  unreadable="$(find "$CLOUD_DIR/api/src" "$CLOUD_DIR/web/src" -type f ! -perm -004)"
  if [ -n "$unreadable" ]; then
    printf '%s\n' "$unreadable" >&2
    die "the files above are not readable by others; run chmod a+r on them"
  fi
}

# run_tests <api|web>. "node --test" succeeds when it finds no tests at all, so their
# presence is checked first.
run_tests() {
  ls "$CLOUD_DIR/$1/test"/*.test.mjs > /dev/null 2>&1 || die "cloud/$1/test holds no tests"
  (cd "$CLOUD_DIR/$1" && node --test) || die "the $1 tests failed; nothing was deployed"
}

# Prints the status of a stack, or NONE when it does not exist.
stack_status() {
  local out
  if out="$(aws cloudformation describe-stacks --stack-name "$1" \
      --query 'Stacks[0].StackStatus' --output text 2>&1)"; then
    printf '%s\n' "$out"
    return 0
  fi
  case "$out" in
    *"does not exist"*)
      printf 'NONE\n'
      ;;
    *)
      printf '%s\n' "$out" >&2
      return 1
      ;;
  esac
}

# stack_output <stack> <output key>
stack_output() {
  aws cloudformation describe-stacks --stack-name "$1" \
    --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue | [0]" --output text
}

# stack_parameter <stack> <parameter key>
stack_parameter() {
  aws cloudformation describe-stacks --stack-name "$1" \
    --query "Stacks[0].Parameters[?ParameterKey=='$2'].ParameterValue | [0]" --output text
}

# Make sure the stack can be created or updated. A stack whose first creation failed
# stays in ROLLBACK_COMPLETE: it holds nothing and cannot be updated, so it is deleted.
prepare_stack() {
  local stack="$1" status
  status="$(stack_status "$stack")"
  case "$status" in
    NONE|REVIEW_IN_PROGRESS|CREATE_COMPLETE|UPDATE_COMPLETE|UPDATE_ROLLBACK_COMPLETE|IMPORT_COMPLETE|IMPORT_ROLLBACK_COMPLETE)
      ;;
    ROLLBACK_COMPLETE)
      echo "$stack is left over from a failed creation and is empty; deleting it"
      aws cloudformation delete-stack --stack-name "$stack"
      aws cloudformation wait stack-delete-complete --stack-name "$stack"
      ;;
    UPDATE_ROLLBACK_FAILED)
      die "$stack is in $status. Let CloudFormation finish the rollback, then run this again:" \
        "aws cloudformation continue-update-rollback --stack-name $stack"
      ;;
    ROLLBACK_FAILED|DELETE_FAILED)
      die "$stack is in $status. See what could not be removed, delete the stack, then run this again:" \
        "aws cloudformation describe-stack-events --stack-name $stack" \
        "aws cloudformation delete-stack --stack-name $stack"
      ;;
    *_IN_PROGRESS)
      die "$stack is busy ($status). Wait until it has finished and run this again."
      ;;
    *)
      die "$stack is in an unexpected state: $status"
      ;;
  esac
}

show_failures() {
  echo "What failed in $1, newest first:" >&2
  aws cloudformation describe-stack-events --stack-name "$1" --max-items 100 \
    --query "StackEvents[?ends_with(ResourceStatus, '_FAILED')].[LogicalResourceId, ResourceStatusReason]" \
    --output text >&2 || true
}

# deploy_stack <stack> <template file> [options of "aws cloudformation deploy" ...]
deploy_stack() {
  local stack="$1" template="$2"
  shift 2
  if ! aws cloudformation deploy --stack-name "$stack" --template-file "$template" \
      --no-fail-on-empty-changeset "$@"; then
    show_failures "$stack"
    die "$stack was not deployed"
  fi
}

# The signing public key in the form the stack takes: base64 of the DER
# SubjectPublicKeyInfo on one line.
signing_public_key() {
  local key
  key="$(openssl pkey -pubin -in "$SIGNING_KEY_FILE" -outform DER | base64 | tr -d '\r\n')" ||
    die "firmware/keys/fw_signing_pub.pem is not a public key in PEM form"
  # Every uncompressed ECDSA P-256 public key starts with the same 27 bytes of DER
  # (36 base64 characters); the two 32-byte coordinates follow. Nothing else fits,
  # in particular no private key and no key of another type.
  if [[ ! "$key" =~ ^MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE[A-Za-z0-9+/]{86}==$ ]]; then
    die "firmware/keys/fw_signing_pub.pem is not an ECDSA P-256 public key"
  fi
  printf '%s\n' "$key"
}

# golden_public_key: the golden image's public key (firmware/keys/golden_promote_pub.pem, from console
# 2.27.7) as base64 DER, or nothing when the file is not there yet: the console then accepts no
# promotion record (cloud/api/src/handlers/golden.mjs). Its private half is kept offline.
golden_public_key() {
  local file="$CLOUD_DIR/../firmware/keys/golden_promote_pub.pem" key
  [ -f "$file" ] || return 0
  key="$(openssl pkey -pubin -in "$file" -outform DER | base64 | tr -d '\r\n')" ||
    die "firmware/keys/golden_promote_pub.pem is not a public key in PEM form"
  if [[ ! "$key" =~ ^MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE[A-Za-z0-9+/]{86}==$ ]]; then
    die "firmware/keys/golden_promote_pub.pem is not an ECDSA P-256 public key"
  fi
  printf '%s\n' "$key"
}

# The Pi OS signing key is kept on the owner's computer and stored only in Secrets Manager. The public half is
# a stack parameter, and is also committed in the Pi-side image when that work is merged.
pi_os_public_key() {
  local key
  if [ -f "$PI_OS_KEY_FILE" ]; then
    key="$(openssl pkey -in "$PI_OS_KEY_FILE" -pubout -outform DER | base64 | tr -d '\r\n')" ||
      die "$PI_OS_KEY_FILE is not a usable Ed25519 private key"
  else
    key="$(stack_parameter "$STACK" PiOsSigningPublicKey 2> /dev/null || true)"
    [ "$key" = None ] && key=""
  fi
  if [ -n "$key" ] && [[ ! "$key" =~ ^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$ ]]; then
    die "the Pi OS key is not an Ed25519 public key"
  fi
  printf '%s\n' "$key"
}

# Find the standard public subnets for Fargate. With no default VPC, builds stay disabled and the stack still
# deploys; the owner can configure a VPC and its public subnet IDs in a later release.
pi_os_builder_network() {
  local vpc subnets
  vpc="$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)" ||
    die "the default VPC could not be read"
  if [ "$vpc" = None ] || [ -z "$vpc" ]; then
    printf '\n'
    return 0
  fi
  subnets="$(aws ec2 describe-subnets --filters "Name=vpc-id,Values=$vpc" Name=default-for-az,Values=true \
    --query 'Subnets[].SubnetId' --output text | tr '\t' ',')" || die "the default VPC subnets could not be read"
  if [ -z "$subnets" ] || [ "$subnets" = None ]; then
    printf '\n'
    return 0
  fi
  printf '%s\n%s\n' "$vpc" "$subnets"
}

# Whether the stack already has its private builder repository (it does not on a first creation).
pi_os_builder_repository_exists() {
  local uri
  uri="$(stack_output "$STACK" PiOsBuilderRepositoryUri 2> /dev/null)" || return 1
  case "$uri" in
    ""|None) return 1 ;;
  esac
  return 0
}

build_and_push_pi_os_builder() {
  local repository uri registry
  repository="${STACK}-pi-os-builder"
  uri="$(stack_output "$STACK" PiOsBuilderRepositoryUri)"
  case "$uri" in
    ""|None) die "$STACK has no PiOsBuilderRepositoryUri output" ;;
  esac
  if aws ecr describe-images --repository-name "$repository" --image-ids "imageTag=$commit" \
    --query 'imageDetails[0].imageDigest' --output text > /dev/null 2>&1; then
    echo "The Pi OS builder image for this commit is already published."
    return 0
  fi
  registry="${uri%%/*}"
  aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$registry" > /dev/null ||
    die "could not sign in to the private Pi OS builder image repository"
  docker build --platform linux/amd64 --tag "$uri:$commit" "$CLOUD_DIR/pi-os-builder" > /dev/null ||
    die "the Pi OS builder image did not build"
  docker push "$uri:$commit" > /dev/null || die "the Pi OS builder image did not publish"
}

# key_fingerprint <base64 DER public key>: SHA-256 of the DER public key, which is what
# the console shows as the key fingerprint.
key_fingerprint() {
  printf '%s' "$1" | openssl base64 -d -A | openssl dgst -sha256 -hex | awk '{ print $NF }'
}

# check_signing_key <key from the file> <yes|no: replacing is intended>
#
# The key in the stack is the console's only trust anchor: it decides which images are
# accepted. The key file is in a public repository with several committers, so a file
# that changed, by a bad merge or otherwise, must not replace that key in passing. If
# the file holds another key than the stack, this run stops, unless it was started
# with --replace-signing-key.
check_signing_key() {
  local key="$1" replace="$2" trusted
  trusted="$(stack_parameter "$STACK" SigningPublicKey)"
  case "$trusted" in
    ""|None) die "$STACK has no SigningPublicKey parameter: it is not a stack of this console" ;;
  esac
  if [ "$trusted" = "$key" ]; then
    echo "It is the key the console trusts already."
    return 0
  fi
  echo "The console trusts the key:  $(key_fingerprint "$trusted")"
  echo "The key file holds the key:  $(key_fingerprint "$key")"
  if [ "$replace" = yes ]; then
    echo "Replacing the key, as --replace-signing-key says."
    return 0
  fi
  die "firmware/keys/fw_signing_pub.pem does not hold the signing key this console trusts." \
    "With another key the console refuses the images it accepts today and accepts images" \
    "signed with that other key. The console was not changed." \
    "If the project's signing key was replaced on purpose, run:" \
    "  cloud/deploy.sh --replace-signing-key" \
    "If not, find out how the file changed before you deploy."
}

# AWS IoT logs to one group per account and Region, which it creates with its first
# entry and in which no entry ever expires. Connections that fail authentication are
# logged there too, and those need no credential. So the group is created here if it
# is missing, and given a retention period if it has none. A period that somebody
# chose is kept.
bound_iot_log() {
  local found out
  found="$(aws logs describe-log-groups --log-group-name-prefix "$IOT_LOG_GROUP" \
    --query "logGroups[?logGroupName=='$IOT_LOG_GROUP'].[logGroupName, to_string(retentionInDays)] | [0]" \
    --output text)"
  case "$found" in
    ""|None)
      if ! out="$(aws logs create-log-group --log-group-name "$IOT_LOG_GROUP" 2>&1)"; then
        case "$out" in
          # AWS IoT created it in this very moment.
          *ResourceAlreadyExistsException*) ;;
          *) die "the log group $IOT_LOG_GROUP could not be created: $out" ;;
        esac
      fi
      ;;
    *$'\t'null)
      ;;
    *)
      echo "The AWS IoT log ($IOT_LOG_GROUP) keeps its entries for ${found##*$'\t'} days."
      return 0
      ;;
  esac
  aws logs put-retention-policy --log-group-name "$IOT_LOG_GROUP" \
    --retention-in-days "$IOT_LOG_RETENTION_DAYS" ||
    die "the log group $IOT_LOG_GROUP has no retention period and could not be given one"
  echo "The AWS IoT log ($IOT_LOG_GROUP) now keeps its entries for $IOT_LOG_RETENTION_DAYS days."
}

# AWS IoT logging is one setting per account and Region. CloudFormation refuses to
# create it when it is already switched on, and the whole stack would roll back.
check_iot_logging_is_free() {
  local disabled
  if disabled="$(aws iot get-v2-logging-options --query disableAllLogs --output text 2> /dev/null)" &&
      [ "$disabled" = False ]; then
    die "AWS IoT logging is already switched on in this account and Region, outside this stack." \
      "The stack cannot take over an existing setting. Look at it with:" \
      "  aws iot get-v2-logging-options" \
      "If nothing else depends on it, switch it off and run this again; the stack then sets it up:" \
      "  aws iot set-v2-logging-options --disable-all-logs"
  fi
}

# Memfault (docs/memfault.md): the files in ~/.cranium. The key is a secret, the slugs are not.
MEMFAULT_KEY_FILE="$HOME/.cranium/memfault_project_key"
PI_OS_KEY_FILE="$HOME/.cranium/pi_os_signing_key.pem"
# The token for Memfault's REST API, for the console's Memfault pages: a secret too.
MEMFAULT_TOKEN_FILE="$HOME/.cranium/memfault_org_token"
MEMFAULT_SLUGS_FILE="$HOME/.cranium/memfault.json"

# memfault_slug_overrides: MemfaultOrgSlug=... and MemfaultProjectSlug=..., one per line, from the
# environment, or else from ~/.cranium/memfault.json. Nothing when neither has them. A slug that is
# not one stops the run before anything changes.
memfault_slug_overrides() {
  local org="${MEMFAULT_ORG_SLUG:-}" project="${MEMFAULT_PROJECT_SLUG:-}" from="the environment" found slug
  if [ -z "$org" ] && [ -z "$project" ] && [ -f "$MEMFAULT_SLUGS_FILE" ]; then
    from="$MEMFAULT_SLUGS_FILE"
    found="$(node -e '
      const value = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      const text = (item) => (typeof item === "string" ? item : "");
      process.stdout.write(`${text(value?.org)} ${text(value?.project)}`);
    ' "$MEMFAULT_SLUGS_FILE" 2> /dev/null)" ||
      die "$MEMFAULT_SLUGS_FILE is not JSON of the form {\"org\": \"...\", \"project\": \"...\"}"
    org="${found%% *}"
    project="${found#* }"
  fi
  if [ -z "$org" ] && [ -z "$project" ]; then
    return 0
  fi
  for slug in "$org" "$project"; do
    [[ "$slug" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] ||
      die "a Memfault slug from $from is not one: lower-case letters, digits and dashes" \
        "Both the organization's and the project's are needed (docs/memfault.md)."
  done
  printf 'MemfaultOrgSlug=%s\nMemfaultProjectSlug=%s\n' "$org" "$project"
}

# Store ~/.cranium/memfault_project_key in the stack's secret, if the file is there. The version's
# token is the SHA-256 of the file: a run with the same key adds no version, and a key that was
# stored before is made the current one again rather than stored twice. The key goes from the file
# to the AWS CLI and nowhere else: not to the screen, a variable or a parameter.
#
# store_secret_file <file> <output of the secret's ARN> <what it is> <what happens without it> [<label>
# [<the file's name to show>]] does the same for any file of ~/.cranium: the project key, the token for
# Memfault's REST API, and Board setup's Wi-Fi defaults. The label starts each line it prints (Memfault).
store_secret_file() {
  local file="$1" output="$2" what="$3" without="$4" label="${5:-Memfault}" shown="${6:-}" arn token stages found
  if [ -z "$shown" ]; then
    # shellcheck disable=SC2088 # a path to show, not to open
    shown="~/.cranium/$(basename "$file")"
  fi
  if [ ! -s "$file" ]; then
    echo "$label: no $what in $shown. $without"
    return 0
  fi
  if [ -n "$(find "$file" -perm -004 2> /dev/null)" ]; then
    echo "Note: other users of this computer can read $shown; chmod 600 it."
  fi
  arn="$(stack_output "$STACK" "$output")"
  case "$arn" in
    ""|None) die "$STACK has no $output output, so the $label $what was not stored" ;;
  esac
  token="$(openssl dgst -sha256 -hex < "$file" | awk '{ print $NF }')"
  [[ "$token" =~ ^[0-9a-f]{64}$ ]] || die "the SHA-256 of $shown could not be worked out"
  stages="$(aws secretsmanager describe-secret --secret-id "$arn" --query 'VersionIdsToStages' --output json)" ||
    die "the $label $what's secret could not be described"
  # "new", "current" or "old", and the version that is current now, if any.
  found="$(printf '%s' "$stages" | TOKEN="$token" node -e '
    const stages = JSON.parse(require("node:fs").readFileSync(0, "utf8")) ?? {};
    const mine = stages[process.env.TOKEN];
    const now = Object.keys(stages).find((id) => (stages[id] ?? []).includes("AWSCURRENT")) ?? "-";
    const state = mine === undefined ? "new" : mine.includes("AWSCURRENT") ? "current" : "old";
    process.stdout.write(`${state} ${now}`);
  ')" || die "the $label $what's secret says something this script cannot read"
  case "${found%% *}" in
    current)
      echo "$label: the $what in $shown is stored already."
      ;;
    new)
      aws secretsmanager put-secret-value --secret-id "$arn" --client-request-token "$token" \
        --secret-string "file://$file" > /dev/null ||
        die "the $label $what could not be stored"
      echo "$label: stored the $what from $shown."
      ;;
    old)
      aws secretsmanager update-secret-version-stage --secret-id "$arn" --version-stage AWSCURRENT \
        --move-to-version-id "$token" --remove-from-version-id "${found#* }" > /dev/null ||
        die "the $label $what that was stored before could not be made the current one again"
      echo "$label: the $what in $shown, stored before, is the current one again."
      ;;
  esac
}

# The project key, which only the forwarder reads, and the token for Memfault's REST API, which only
# the console's API reads (docs/memfault.md).
store_memfault_secrets() {
  store_secret_file "$MEMFAULT_KEY_FILE" MemfaultProjectKeyArn "project key" \
    "The boards' chunks are dropped and the boards keep them until one is stored: see docs/memfault.md."
  store_secret_file "$MEMFAULT_TOKEN_FILE" MemfaultOrgTokenArn "token" \
    "The console cannot show what Memfault knows until one is stored: see docs/memfault.md."
}

store_pi_os_signing_key() {
  store_secret_file "$PI_OS_KEY_FILE" PiOsSigningKeyArn "Pi OS signing key" \
    "Pi OS release builds remain unavailable until ~/.cranium/pi_os_signing_key.pem is stored."
}

# Board setup's Wi-Fi defaults (docs/new-board-setup.md, "The Wi-Fi defaults"): the network of
# ~/.cranium/wifi_defaults.json, or else of ~/.cranium/wifi_secrets.h, as JSON { ssid, passphrase,
# security }, checked by the firmware's rules and stored by store_secret_file. The JSON goes to a file
# of mode 600 in this run's own folder, removed right after and when the run ends; nothing of it is
# printed, and an error says what is wrong, never the value.
WIFI_SECRETS_FILE="$HOME/.cranium/wifi_secrets.h"
WIFI_DEFAULTS_FILE="$HOME/.cranium/wifi_defaults.json"

# wifi_defaults_json <file>: the JSON of a wifi_secrets.h or a wifi_defaults.json, on standard output.
wifi_defaults_json() {
  node -e '
    const fs = require("node:fs");
    const file = process.argv[1];
    const text = fs.readFileSync(file, "utf8");
    const fail = (why) => {
      process.stderr.write(`${why}\n`);
      process.exit(1);
    };
    let value;
    if (file.endsWith(".json")) {
      try {
        value = JSON.parse(text);
      } catch {
        fail("it is not JSON");
      }
      if (value === null || typeof value !== "object" || Array.isArray(value)) fail("it is not a JSON object");
    } else {
      const unquote = (match) => (match ? match[1].replace(/\\(.)/g, "$1") : undefined);
      const security = /^#define WIFI_SECRETS_SECURITY\s+([A-Za-z0-9_]+)\s*$/m.exec(text);
      value = {
        ssid: unquote(/^#define WIFI_SECRETS_SSID "((?:[^"\\]|\\.)*)"\s*$/m.exec(text)),
        passphrase: unquote(/^#define WIFI_SECRETS_PASSPHRASE "((?:[^"\\]|\\.)*)"\s*$/m.exec(text)),
        security: security ? security[1] : undefined,
      };
    }
    const { ssid, passphrase } = value;
    const security = value.security ?? "WPA2_PSK";
    const bytes = (item) => Buffer.byteLength(item, "utf8");
    const control = /[\u0000-\u0008\u000a-\u001f\u007f]/;
    if (typeof ssid !== "string" || bytes(ssid) < 1 || bytes(ssid) > 32 || control.test(ssid) || ssid.includes("|"))
      fail("the network name must be 1 to 32 bytes, with no control character and no |");
    if (typeof passphrase !== "string" || bytes(passphrase) < 8 || bytes(passphrase) > 63 || control.test(passphrase))
      fail("the passphrase must be 8 to 63 bytes, with no control character");
    if (!["WPA2_PSK", "WPA2_PSK_SHA256", "WPA3_SAE"].includes(security))
      fail("the security must be WPA2_PSK, WPA2_PSK_SHA256 or WPA3_SAE");
    process.stdout.write(JSON.stringify({ ssid, passphrase, security }));
  ' "$1"
}

store_wifi_defaults() {
  local from shown made
  if [ -s "$WIFI_DEFAULTS_FILE" ]; then
    from="$WIFI_DEFAULTS_FILE"
  elif [ -s "$WIFI_SECRETS_FILE" ]; then
    from="$WIFI_SECRETS_FILE"
  else
    echo "Wi-Fi defaults: none in ~/.cranium/wifi_secrets.h. The one stored stays as it is; without one," \
      "Board setup's fields start empty (docs/new-board-setup.md)."
    return 0
  fi
  # shellcheck disable=SC2088 # a path to show, not to open
  shown="~/.cranium/$(basename "$from")"
  if [ -n "$(find "$from" -perm -004 2> /dev/null)" ]; then
    echo "Note: other users of this computer can read $shown; chmod 600 it."
  fi
  made="$(mktemp -d "${WORK:-${TMPDIR:-/tmp}}/wifi.XXXXXX")" || die "no folder for the Wi-Fi defaults"
  chmod 700 "$made"
  if ! (umask 077 && wifi_defaults_json "$from" > "$made/wifi_defaults.json"); then
    rm -rf "$made"
    die "the Wi-Fi network in $shown was not stored: it breaks the firmware's rules (above)" \
      "Write it again with: python tools/cranium_secrets.py wifi"
  fi
  store_secret_file "$made/wifi_defaults.json" WifiDefaultsArn "network" \
    "Board setup's fields start empty without one." "Wi-Fi defaults" "$shown"
  rm -rf "$made"
}

# All stack outputs as one flat JSON object, plus the AWS IoT data endpoint.
write_outputs() {
  local outputs endpoint
  outputs="$(aws cloudformation describe-stacks --stack-name "$STACK" \
    --query 'Stacks[0].Outputs' --output json)"
  endpoint="$(aws iot describe-endpoint --endpoint-type iot:Data-ATS \
    --query endpointAddress --output text)"
  printf '%s' "$outputs" | IOT_ENDPOINT="$endpoint" node -e '
    const flat = {};
    for (const { OutputKey, OutputValue } of JSON.parse(require("node:fs").readFileSync(0, "utf8"))) {
      flat[OutputKey] = OutputValue;
    }
    flat.IotEndpoint = process.env.IOT_ENDPOINT;
    process.stdout.write(JSON.stringify(flat, null, 2) + "\n");
  ' > "$DEPLOY_DIR/outputs.json.tmp"
  mv "$DEPLOY_DIR/outputs.json.tmp" "$DEPLOY_DIR/outputs.json"
}

# Only a commit on the prod branch goes live (docs/release-flow.md): main holds reviewed work, prod what is
# deployed, and prod moves only to a commit of main. The commit checked out must be prod's tip or an older
# commit of prod (a roll back), and on main as well, with cloud/, firmware/keys/ and the changelogs as committed:
# a changed or untracked file there counts, even with git set to hide untracked files, and so does a file git
# was told not to look at (hidden_files), a sparse checkout, a file whose bytes are not the commit's though git
# status says nothing (changed_bytes), and an ignored file that the package holds (source_changes); other ignored
# files (.deploy/, the generated JSON) do not. Both branches are fetched into their own refs, so nothing else that
# fetches in this checkout can change what is compared. A work tree that config puts in another folder
# (core.worktree) stops it, as git would check that folder instead. The commit it passed goes into PROD_CHECKED for
# still_checked, which runs again after the tests, before the first deploy, and right before and after step 6 packages.
# Only a folder with no .git of its own (an unpacked copy, even one inside another checkout) deploys
# unchecked, with a warning. A .git that git cannot read (a worktree whose main clone moved) stops it, and so
# does one that is no checkout (an empty folder, say), which git would read as part of the checkout around it.
# CRANIUM_DEPLOY_ANY_COMMIT=1 skips the check, for an emergency the owner asked for.
check_prod() {
  local repo head prefix hidden changed url
  if [ "${CRANIUM_DEPLOY_ANY_COMMIT:-}" = 1 ]; then
    echo "Note: CRANIUM_DEPLOY_ANY_COMMIT=1, so this deploys without checking that the commit is on prod."
    return 0
  fi
  if [ ! -e "$REPO_DIR/.git" ]; then
    printf 'warning: %s\n         %s\n' "this copy is not a git checkout, so nothing shows that it is on prod." \
      "It deploys unchecked; deploy a checkout of prod instead (docs/release-flow.md)." >&2
    return 0
  fi
  repo="$REPO_DIR"
  head="$(git -C "$repo" rev-parse --verify HEAD)" ||
    die "git cannot read this checkout, so nothing was deployed" \
      "A worktree whose main clone moved needs git worktree repair; or deploy another checkout of prod."
  prefix="$(git -C "$repo" rev-parse --show-prefix)"
  [ -z "$prefix" ] ||
    die "git reads this copy as $prefix of another checkout, so nothing was deployed" \
      "Its .git is not a checkout of its own. Deploy a checkout of prod."
  [ "$(git -C "$repo" rev-parse --show-toplevel)" -ef "$repo" ] ||
    die "git's work tree for this checkout is another folder (core.worktree), so nothing was deployed" \
      "git would check that folder, and the package is made from this one. Deploy a checkout of prod."
  # remote.origin.url, a pushurl or a url.*.insteadOf in config would have prod and main read from, or prod pushed to,
  # another repository, where an unreviewed commit is on both.
  for url in "$(git -C "$repo" ls-remote --get-url origin)" "$(git -C "$repo" remote get-url --push origin 2> /dev/null)"; do
    printf '%s\n' "${ORIGIN_URLS[@]}" | grep -qxF -- "$url" ||
      die "origin fetches from or pushes to $url, not the repository on GitHub, so nothing was deployed" \
        "Check remote.origin.url, remote.origin.pushurl and url.*.insteadOf (docs/release-flow.md)."
  done
  git -C "$repo" fetch -q origin +refs/heads/prod:refs/remotes/origin/prod +refs/heads/main:refs/remotes/origin/main ||
    die "could not fetch prod and main, so nothing was deployed" "Only a commit on prod is deployed (docs/release-flow.md)."
  git -C "$repo" merge-base --is-ancestor "$head" refs/remotes/origin/prod ||
    die "${head:0:8} is not on the prod branch, so nothing was deployed" \
      "Deploy from a checkout of prod. prod moves only in a prod deploy the owner approved," \
      "in step 3 of docs/release-flow.md."
  git -C "$repo" merge-base --is-ancestor "$head" refs/remotes/origin/main ||
    die "${head:0:8} is on prod but not on main, so nothing was deployed" \
      "prod moves only to a commit of main (docs/release-flow.md)."
  # git status says nothing of what a sparse checkout leaves out, nor of a file git was told not to look at.
  [ "$(git -C "$repo" config --bool core.sparseCheckout || true)" != true ] ||
    die "this is a sparse checkout, so nothing was deployed" \
      "git status says nothing of the files it leaves out. Deploy a full, clean checkout of prod."
  hidden="$(hidden_files cloud firmware/keys "$CHANGELOGS")" ||
    die "git could not list the files of this checkout, so nothing was deployed"
  [ -z "$hidden" ] ||
    die "git was told not to look at files in cloud/, firmware/keys/ or a changelog, so nothing was deployed" \
      "git ls-files -v shows them in lower case (--assume-unchanged) or as S (--skip-worktree):" "$hidden" \
      "Deploy a full, clean checkout of prod."
  # The changelogs too: web/build-versions.mjs makes the console's notes and GET /api/apps from them.
  changed="$(prod_changes)" || die "git could not say what has changed in this checkout, so nothing was deployed"
  [ -z "$changed" ] ||
    die "cloud/, firmware/keys/ or a changelog has files that are not committed, so nothing was deployed" \
      "Changed, new, or ignored:" "$changed" "Deploy a clean checkout of prod."
  PROD_CHECKED="$head"
  echo "Deploying ${head:0:8}, which is on prod and main."
}

# still_checked COMMIT: stops unless the checkout is still the commit check_prod passed, clean, and so is COMMIT,
# the one the stack will name. The tests run after that check, and the package is made from the checkout as it is
# then: someone may switch or edit it in between. Without the check (CRANIUM_DEPLOY_ANY_COMMIT=1, or a copy with no
# git) it does nothing.
still_checked() {
  [ -n "${PROD_CHECKED:-}" ] || return 0
  local now changes
  now="$(source_commit)"
  changes="$(prod_changes)" || die "git could not say what has changed in this checkout, so $DEPLOYED_SO_FAR"
  [ "$now" = "$PROD_CHECKED" ] && [ "$1" = "$PROD_CHECKED" ] && [ -z "$changes" ] ||
    die "the checkout changed after the prod check passed ${PROD_CHECKED:0:8}, so $DEPLOYED_SO_FAR" \
      "It is now at ${now:0:8}${changes:+, with changes}. Deploy a checkout of prod that nothing else uses meanwhile."
}

main() {
  local arg requested_protection="" replace_signing_key=no slugs_given=no slugs slug
  local extra=()
  for arg in "$@"; do
    case "$arg" in
      -h|--help)
        usage
        exit 0
        ;;
      --replace-signing-key)
        replace_signing_key=yes
        ;;
      UserPoolDeletionProtection=ACTIVE|UserPoolDeletionProtection=INACTIVE)
        requested_protection="${arg#*=}"
        extra+=("$arg")
        ;;
      SlotSize=*|LoadAddress=*|IotLogLevel=*|RestrictIotLoggingTrust=*|ConsoleDomainName=*|ConsoleCertificateArn=*|HomeDomainName=*|HomeCertificateArn=*|MemfaultChunksHost=*)
        extra+=("$arg")
        ;;
      MemfaultOrgSlug=*|MemfaultProjectSlug=*)
        slugs_given=yes
        extra+=("$arg")
        ;;
      CustomerDomainName=*|CustomerCertificateArn=*|CustomerSelfSignUp=true|CustomerSelfSignUp=false)
        extra+=("$arg")
        ;;
      *)
        # Refused here: "aws cloudformation deploy" silently ignores unknown names.
        die "unknown argument: $arg" "Run cloud/deploy.sh --help for the parameters."
        ;;
    esac
  done

  check_tools
  check_sources
  remove_generated
  check_prod
  # The link to a board in Memfault: from the arguments, else the environment or ~/.cranium/memfault.json.
  if [ "$slugs_given" = no ]; then
    slugs="$(memfault_slug_overrides)" || exit 1
    for slug in $slugs; do
      extra+=("$slug")
    done
  fi

  step "1/9 Account"
  local identity account caller limit
  identity="$(aws sts get-caller-identity --query '[Account, Arn]' --output text)" ||
    die "no usable AWS credentials; set AWS_PROFILE to a signed-in profile"
  account="${identity%%$'\t'*}"
  caller="${identity#*$'\t'}"
  echo "Account $account, Region $AWS_REGION, signed in as $caller"
  case "$caller" in
    *:root)
      echo "Note: this is the root user of the account. It works, but an IAM Identity Center"
      echo "user or an IAM role is the safer habit."
      ;;
  esac
  limit="$(aws lambda get-account-settings \
    --query 'AccountLimit.ConcurrentExecutions' --output text)"
  echo "Lambda concurrent executions limit: $limit"
  if [[ "$limit" =~ ^[0-9]+$ ]] && [ "$limit" -lt 50 ]; then
    echo "Note: that is the reduced limit of a new account. If the console answers 429 or 503"
    echo "when several people open it at once, ask for a higher \"Concurrent executions\" quota"
    echo "for Lambda in Service Quotas. Do not reserve concurrency for the functions."
  fi

  step "2/9 Tests"
  run_tests api
  run_tests web
  # The tests take a while, and step 3 deploys cloud/infra/bootstrap.yaml from the checkout as it is by then.
  still_checked "$(source_commit)"

  umask 077
  mkdir -p "$DEPLOY_DIR"
  WORK="$(mktemp -d "$DEPLOY_DIR/deploy.XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT
  # The CLI builds the zip files and a copy of the template in its temporary
  # directory: keep that inside .deploy as well.
  export TMPDIR="$WORK"

  step "3/9 Bootstrap stack ($BOOTSTRAP_STACK)"
  local artifacts_bucket
  prepare_stack "$BOOTSTRAP_STACK"
  deploy_stack "$BOOTSTRAP_STACK" "$CLOUD_DIR/infra/bootstrap.yaml"
  DEPLOYED_SO_FAR="only the bootstrap stack ($BOOTSTRAP_STACK) was deployed"
  artifacts_bucket="$(stack_output "$BOOTSTRAP_STACK" ArtifactsBucketName)"
  case "$artifacts_bucket" in
    ""|None) die "$BOOTSTRAP_STACK has no ArtifactsBucketName output" ;;
  esac

  step "4/9 Signing public key"
  local signing_key
  signing_key="$(signing_public_key)"
  echo "SHA-256 fingerprint: $(key_fingerprint "$signing_key")"
  echo "The Firmware page of the console shows the same fingerprint."
  local pi_os_key pi_builder_network pi_builder_vpc pi_builder_subnets
  pi_os_key="$(pi_os_public_key)"
  pi_builder_network="$(pi_os_builder_network)"
  pi_builder_vpc="${pi_builder_network%%$'\n'*}"
  pi_builder_subnets="${pi_builder_network#*$'\n'}"
  [ "$pi_builder_subnets" = "$pi_builder_network" ] && pi_builder_subnets=""
  if [ -z "$pi_builder_vpc" ] || [ -z "$pi_builder_subnets" ]; then
    echo "No default VPC public subnets were found; Pi OS builds will stay disabled."
  fi

  step "5/9 State of $STACK"
  local status
  # Parameters that only a first deployment sets.
  local creation=()
  prepare_stack "$STACK"
  status="$(stack_status "$STACK")"
  case "$status" in
    NONE|REVIEW_IN_PROGRESS)
      echo "Not deployed yet; it will be created"
      # Fixed for the life of the user pool, so it is chosen here and never again.
      creation=(SignInNamesCaseSensitive=false)
      if [ "$requested_protection" = ACTIVE ]; then
        die "UserPoolDeletionProtection=ACTIVE cannot be given for the first deployment:" \
          "a protected pool could not be removed if the creation failed. Leave it out;" \
          "the protection is switched on as soon as the stack exists."
      fi
      check_iot_logging_is_free
      ;;
    *)
      echo "$status; it will be updated"
      check_signing_key "$signing_key" "$replace_signing_key"
      if [ "$(stack_parameter "$STACK" SignInNamesCaseSensitive)" != false ]; then
        echo "Note: this user pool compares sign-in names exactly, capitals included. That is"
        echo "fixed for the life of a pool. cloud/users.sh keeps every address in lower case,"
        echo "and users have to type theirs that way. A console that is deployed anew does not"
        echo "have this limit (cloud/teardown.sh, then cloud/deploy.sh)."
      fi
      ;;
  esac

  step "6/9 Package and deploy $STACK"
  local commit changes tree=unknown
  commit="$(source_commit)"
  if [ "$commit" != unknown ]; then
    changes="$(source_changes)" || die "git could not say what has changed in this checkout"
    if [ -z "$changes" ]; then
      tree=clean
    else
      tree=dirty
      echo "Note: these files go into the deployment and differ from commit ${commit:0:12}:"
      printf '%s\n' "$changes" | sed 's/^/  /'
    fi
  fi
  echo "Built from commit $commit ($tree)"
  still_checked "$commit"
  remove_generated
  # What the console's History page shows. It goes into the package, and without it the
  # page says that there is none: not a reason to stop a deployment.
  node "$CLOUD_DIR/web/build-history.mjs" --repo "$REPO_DIR" --commit "$commit" --tree "$tree" \
    || echo "Note: the console's History page will say that it has no history."
  # The console's version (cloud/VERSION) and the changelogs' notes, for the console's footer, What's new
  # and Apps page, and for the API (docs/versions.md). Into both packages; without it they say none is known.
  # And release-notes.json, every changelog entry in full with its tag, for the Release notes page only.
  node "$CLOUD_DIR/web/build-versions.mjs" --repo "$REPO_DIR" --commit "$commit" --tree "$tree" \
    --out "$CLOUD_DIR/web/src/site/assets/versions.json" --out "$CLOUD_DIR/api/src/versions.json" \
    --notes "$CLOUD_DIR/web/src/site/assets/release-notes.json" \
    || echo "Note: the console will not show its version or its release notes, and the Apps page not the iPhone app's note."
  aws cloudformation package \
    --template-file "$CLOUD_DIR/infra/template.yaml" \
    --s3-bucket "$artifacts_bucket" --s3-prefix "$STACK" \
    --output-template-file "$DEPLOY_DIR/packaged.yaml" > /dev/null
  still_checked "$commit"
  local golden_key
  golden_key="$(golden_public_key)" || exit 1
  local overrides=("SigningPublicKey=$signing_key" "GoldenPublicKey=$golden_key"
    "PiOsSigningPublicKey=$pi_os_key" "PiOsBuilderVpcId=$pi_builder_vpc" "PiOsBuilderSubnetIds=$pi_builder_subnets"
    "DeployedCommit=$commit" "DeployedTree=$tree"
    ${creation[@]+"${creation[@]}"} ${extra[@]+"${extra[@]}"})
  # The task definition names this commit's builder image, so the image goes up before the stack changes. On a
  # first creation the repository does not exist yet, and the image follows the stack.
  local builder_first=no
  if pi_os_builder_repository_exists; then
    build_and_push_pi_os_builder
    builder_first=yes
  fi
  deploy_stack "$STACK" "$DEPLOY_DIR/packaged.yaml" \
    --s3-bucket "$artifacts_bucket" --s3-prefix "$STACK" \
    --capabilities CAPABILITY_IAM --parameter-overrides "${overrides[@]}"
  DEPLOYED_SO_FAR="the console stack was updated"
  if [ "$builder_first" = no ]; then
    DEPLOYED_SO_FAR="the console stack was created; the Pi OS builder image is not yet published"
    build_and_push_pi_os_builder
  fi

  step "7/9 Outputs"
  write_outputs
  echo "Wrote cloud/.deploy/outputs.json"
  bound_iot_log
  store_memfault_secrets
  store_pi_os_signing_key
  store_wifi_defaults

  step "8/9 Deletion protection of the user pool and the tables"
  # The stack is created with the protection off, because a protected pool or table
  # cannot be removed when a first creation fails and rolls back. Once the stack exists
  # the protection is switched on, unless this run asked for a value itself.
  if [ -n "$requested_protection" ]; then
    echo "$requested_protection, as requested on the command line"
  elif [ "$(stack_parameter "$STACK" UserPoolDeletionProtection)" = ACTIVE ]; then
    echo "ACTIVE"
  else
    echo "Switching it on"
    deploy_stack "$STACK" "$DEPLOY_DIR/packaged.yaml" \
      --s3-bucket "$artifacts_bucket" --s3-prefix "$STACK" \
      --capabilities CAPABILITY_IAM \
      --parameter-overrides "${overrides[@]}" UserPoolDeletionProtection=ACTIVE
  fi

  step "9/9 Done"
  echo "Console: $(stack_output "$STACK" ConsoleUrl)"
  local customer_url
  customer_url="$(stack_output "$STACK" CustomerUrl)"
  if [ -n "$customer_url" ] && [ "$customer_url" != None ]; then
    echo "Customer site: $customer_url (admin mode: ${customer_url}admin)"
  fi
  echo "Deployed from commit $(stack_output "$STACK" DeployedCommit) ($(stack_output "$STACK" DeployedTree))"
  echo
  echo "Next steps"
  echo "  1. Give yourself an account:  cloud/users.sh add <your e-mail> release-manager"
  echo "  2. Check the deployment:      cloud/smoke.sh"
  echo "  3. Provision a board:         python3 tools/provision_device.py"
  echo "  4. Watch what happens:        cloud/logs.sh api      (or web, access, iot)"
}

main "$@"
