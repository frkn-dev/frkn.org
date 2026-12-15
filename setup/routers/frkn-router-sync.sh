#!/bin/sh
# frkn-router-sync.sh — FRKN on OpenWrt (AmneziaWG): pick a server from the subscription
# automatically, bring the tunnel up, and move to another server when the current one dies.
#
#   sh frkn-router-sync.sh setup <UUID> [pool]   first-time setup (UUID from the cabinet; frkn://sub/<uuid> also accepted)
#   sh frkn-router-sync.sh list                  countries/pools available to this subscription
#   sh frkn-router-sync.sh use <n|pool>          switch to another country/pool
#   sh frkn-router-sync.sh sync                  check + repair (run by cron every 5 min)
#   sh frkn-router-sync.sh status                current server and handshake
#   sh frkn-router-sync.sh remove                remove the interface, cron line and state
#
# How it works (same flow as the FRKN apps):
#   1. a device keypair is generated on the router (the private key never leaves it);
#   2. POST /v1/locations -> cards (shard:pool:amnezia_peer) with nodes and obfuscation params;
#   3. POST /v1/peers -> one peer per card (idempotent: an existing peer in the pool is returned);
#   4. the answer is written to UCI (`network.frkn`, proto amneziawg) and brought up with ifup;
#   5. every 5 minutes cron checks the handshake; when it is stale the script rotates over the
#      nodes of the same card, then over the other cards.
#
# Client routes of api.frkn.org take an RSA+AES envelope only (`keyPayload`/`apiPayload`) and
# answer with raw AES-256-CBC bytes, error bodies included. openssl-util, curl, jsonfilter and
# hexdump are required (busybox has no base64/od on OpenWrt).
#
# Requires: amneziawg (awg + netifd proto amneziawg), curl, openssl-util, jsonfilter.
# Test hooks: FRKN_SYNC_STATE, FRKN_SYNC_IFACE, FRKN_SYNC_ROUTE=0, FRKN_SYNC_FIREWALL=0, FRKN_API.

set -u

SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")
API=${FRKN_API:-https://api.frkn.org}
S=${FRKN_SYNC_STATE:-/etc/frkn-router}
IFACE=${FRKN_SYNC_IFACE:-frkn}
PEER_SECTION="${IFACE}_peer"
ROUTE=${FRKN_SYNC_ROUTE:-1}
FW=${FRKN_SYNC_FIREWALL:-1}
CARDS_TTL=1800
HS_FRESH=180
API_PUBKEY='-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu5Vj4ic6mOMTdGqiqI93
1d5Btn2iQL36x+SaMwzpymuhU222A7iWTbEY/JJdcwfl8c3LAh+GWWgnF/YWv2RM
Z/TN4SkKF7BqV9IfK9Xp/NP3cXs+KBWi2fiiq+6P/CSQBiVRhVBit5xO/jz+y7vY
iwdCey2f0q0j5BjsJDyQ9EHdWZskSxyQHWqtPR+xWlClPEFpfVs01d81wNiC2DGd
xcSuUn96BVFwqfAl9ddFmU9PAyQ8Oi1ZIpIOSI9kCl1aGg8dHcdHeH2KiqirSq9P
HEfP6xu5xG62YzO4PIOZnSNf/Mzq05ZqAKJTmBuOQmibp961/p9RUn22vyiP0pQD
IQIDAQAB
-----END PUBLIC KEY-----'

T=$(mktemp -d /tmp/frkn-sync.XXXXXX)
trap 'rm -rf "$T"' EXIT INT TERM

log() { logger -t frkn-router-sync "$*" 2>/dev/null; echo "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

need_deps() {
	for b in awg openssl curl jsonfilter hexdump uci; do
		command -v "$b" >/dev/null 2>&1 && continue
		case "$b" in
			awg) pkg=amneziawg-tools ;;
			openssl) pkg=openssl-util ;;
			*) pkg=$b ;;
		esac
		die "missing $b — install: opkg update && opkg install $pkg (or apk add $pkg)"
	done
	[ -f /lib/netifd/proto/amneziawg.sh ] || die "netifd proto amneziawg not found — install AmneziaWG first (see frkn.org/setup/routers/)"
}

uplink_dev() {
	ip route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev"){d=$(i+1); if(d !~ /^(awg|frkn)/){print d; exit}}}'
}

# POST an AGW-envelope request; prints the HTTP code, decrypts the reply into <outfile>.
api() { # api <path> <json-body> <outfile>
	_path=$1; _body=$2; _out=$3
	head -c 32 /dev/urandom > "$T/key.bin"
	head -c 32 /dev/urandom > "$T/iv.bin"
	head -c 8 /dev/urandom > "$T/salt.bin"
	KHEX=$(hexdump -v -e '1/1 "%02x"' "$T/key.bin")
	IV16=$(hexdump -v -e '1/1 "%02x"' "$T/iv.bin" | cut -c1-32)
	KB64=$(openssl base64 -A -in "$T/key.bin")
	IVB64=$(openssl base64 -A -in "$T/iv.bin")
	SB64=$(openssl base64 -A -in "$T/salt.bin")
	printf '{"aes_key":"%s","aes_iv":"%s","aes_salt":"%s"}' "$KB64" "$IVB64" "$SB64" > "$T/key.json"
	openssl pkeyutl -encrypt -pubin -inkey "$S/agw_public.pem" -pkeyopt rsa_padding_mode:pkcs1 \
		-in "$T/key.json" -out "$T/key.enc" 2>/dev/null || return 1
	printf '%s' "$_body" > "$T/body.json"
	openssl enc -aes-256-cbc -K "$KHEX" -iv "$IV16" -in "$T/body.json" -out "$T/api.enc" || return 1
	printf '{"keyPayload":"%s","apiPayload":"%s"}' "$(openssl base64 -A -in "$T/key.enc")" \
		"$(openssl base64 -A -in "$T/api.enc")" > "$T/req.json"
	BIND=""
	[ -n "$(uplink_dev)" ] && BIND="--interface $(uplink_dev)"
	# shellcheck disable=SC2086
	_code=$(curl -sk $BIND -o "$T/resp.bin" -w '%{http_code}' -m 25 -X POST \
		-H 'Content-Type: application/json' --data-binary @"$T/req.json" "$API$_path")
	: > "$_out"
	[ -s "$T/resp.bin" ] && openssl enc -d -aes-256-cbc -K "$KHEX" -iv "$IV16" -in "$T/resp.bin" > "$_out" 2>/dev/null
	echo "${_code:-000}"
}

api_msg() { jsonfilter -e '@.message' < "$1" 2>/dev/null; }

ensure_identity() {
	mkdir -p "$S"; chmod 700 "$S"
	printf '%s\n' "$API_PUBKEY" > "$S/agw_public.pem"
	umask 077
	[ -s "$S/key" ] || { awg genkey > "$S/key"; chmod 600 "$S/key"; }
	[ -s "$S/uid" ] || { openssl rand -hex 16 > "$S/uid"; chmod 600 "$S/uid"; }
	PRIV=$(cat "$S/key")
	PUBKEY=$(awg pubkey < "$S/key")
	DEVUID=$(cat "$S/uid")
}

refresh_cards() { # refresh_cards [force]
	_now=$(date +%s)
	_stamp=$(cat "$S/cards.stamp" 2>/dev/null || echo 0)
	if [ -s "$S/cards.json" ] && [ "${1:-}" != "force" ] && [ $((_now - _stamp)) -lt $CARDS_TTL ]; then
		return 0
	fi
	_sub=$(cat "$S/uuid" 2>/dev/null)
	[ -n "$_sub" ] || die "no subscription — run: $SELF setup <UUID>"
	_code=$(api /v1/locations "{\"subscription_id\":\"$_sub\"}" "$T/loc.json")
	if [ "$_code" = "200" ] && [ -s "$T/loc.json" ]; then
		jsonfilter -e '@.response' < "$T/loc.json" > "$S/cards.json.new" 2>/dev/null || true
		if [ -s "$S/cards.json.new" ]; then
			mv "$S/cards.json.new" "$S/cards.json"
			date +%s > "$S/cards.stamp"
			return 0
		fi
	fi
	[ -s "$S/cards.json" ] || die "cannot fetch server list (api http $_code: $(api_msg "$T/loc.json"))"
	log "server list refresh failed (http $_code), keeping cached list"
}

card_idx() { # card_idx <card_id> -> index in pools
	_i=0
	for _c in $(jsonfilter -e '@.pools[*].card_id' < "$S/cards.json" 2>/dev/null); do
		[ "$_c" = "$1" ] && { echo "$_i"; return 0; }
		_i=$((_i + 1))
	done
	return 1
}

card_valid() { # card_valid <idx> — peer card with a server key and obfuscation
	_k=$(jsonfilter -e "@.pools[$1].kind" < "$S/cards.json" 2>/dev/null)
	[ "$_k" = "peer" ] || return 1
	case "$(jsonfilter -e "@.pools[$1].card_id" < "$S/cards.json" 2>/dev/null)" in
		*:amnezia_peer) ;;
		*) return 1 ;;
	esac
	[ -n "$(jsonfilter -e "@.pools[$1].nodes[0].server_public_key" < "$S/cards.json" 2>/dev/null)" ] || return 1
	[ -n "$(jsonfilter -e "@.pools[$1].nodes[0].obfuscation.jc" < "$S/cards.json" 2>/dev/null)" ] || return 1
}

card_name() {
	_n=$(jsonfilter -e "@.pools[$1].pool_translation.ru" < "$S/cards.json" 2>/dev/null)
	[ -n "$_n" ] || _n=$(jsonfilter -e "@.pools[$1].country_name" < "$S/cards.json" 2>/dev/null)
	[ -n "$_n" ] || _n=$(jsonfilter -e "@.pools[$1].pool" < "$S/cards.json" 2>/dev/null)
	echo "${_n:-?}"
}

card_nodes() {
	jsonfilter -e "@.pools[$1].nodes[*].endpoint" < "$S/cards.json" 2>/dev/null | grep -c .
}

# list valid cards as "idx|card_id|pool|name|nodes"
valid_cards() {
	_i=0
	for _c in $(jsonfilter -e '@.pools[*].card_id' < "$S/cards.json" 2>/dev/null); do
		if card_valid "$_i"; then
			printf '%s|%s|%s|%s|%s\n' "$_i" "$_c" \
				"$(jsonfilter -e "@.pools[$_i].pool" < "$S/cards.json")" \
				"$(card_name "$_i")" "$(card_nodes "$_i")"
		fi
		_i=$((_i + 1))
	done
}

hs_epoch() {
	awg show "$IFACE" latest-handshakes 2>/dev/null | awk '{e=$2+0; if(e>m) m=e} END{print m+0}'
}

hs_fresh() {
	_e=$(hs_epoch)
	[ "${_e:-0}" -gt 0 ] 2>/dev/null || return 1
	[ $(( $(date +%s) - _e )) -lt $HS_FRESH ]
}

ensure_peer() { # ensure_peer <idx> — prints "<address> <peer_id>"; returns 1 on failure
	_cid=$(jsonfilter -e "@.pools[$1].card_id" < "$S/cards.json")
	_pool=$(jsonfilter -e "@.pools[$1].pool" < "$S/cards.json" 2>/dev/null)
	_pslug=$(printf '%s' "$_pool" | tr -c 'a-z0-9' '-' | cut -c1-8)
	_hash=$(printf '%s' "$_cid" | md5sum | cut -c1-6)
	_label="router-${_pslug%-}-$_hash"
	_body=$(printf '{"subscription_id":"%s","device_uid":"%s","device_name":"openwrt-router","card_id":"%s","public_key":"%s","label":"%s"}' \
		"$(cat "$S/uuid")" "$DEVUID" "$_cid" "$PUBKEY" "$_label")
	_code=$(api /v1/peers "$_body" "$T/peer.json")
	case "$_code" in
		200)
			_pid=$(jsonfilter -e '@.response.peer.peer_id' < "$T/peer.json")
			_addr=$(jsonfilter -e '@.response.peer.address' < "$T/peer.json")
			_addr=${_addr%%/*}
			[ -n "$_addr" ] || return 1
			echo "$_addr $_pid"
			return 0 ;;
		402) log "traffic quota exhausted — top up the subscription (api: $(api_msg "$T/peer.json"))"; return 2 ;;
		403) log "card not granted: $(api_msg "$T/peer.json")"; return 3 ;;
		*) log "peer request failed (http $_code: $(api_msg "$T/peer.json"))"; return 1 ;;
	esac
}

write_uci() { # write_uci <idx> <node_idx> <address>
	_ci=$1; _nk=$2; _addr=$3
	_cid=$(jsonfilter -e "@.pools[$_ci].card_id" < "$S/cards.json")
	_ep=$(jsonfilter -e "@.pools[$_ci].nodes[$_nk].endpoint" < "$S/cards.json")
	_host=${_ep%:*}; _port=${_ep##*:}
	_spk=$(jsonfilter -e "@.pools[$_ci].nodes[$_nk].server_public_key" < "$S/cards.json")
	_mtu=$(jsonfilter -e "@.pools[$_ci].nodes[$_nk].mtu" < "$S/cards.json"); [ -n "$_mtu" ] || _mtu=1420
	_ka=$(jsonfilter -e "@.pools[$_ci].nodes[$_nk].keepalive" < "$S/cards.json"); [ -n "$_ka" ] || _ka=25

	uci -q delete "network.$IFACE"
	uci set "network.$IFACE=interface"
	uci set "network.$IFACE.proto=amneziawg"
	uci set "network.$IFACE.auto=1"
	uci set "network.$IFACE.private_key=$PRIV"
	uci set "network.$IFACE.addresses=${_addr}/32"
	uci set "network.$IFACE.mtu=$_mtu"
	for _f in jc jmin jmax s1 s2 s3 s4 h1 h2 h3 h4 i1 i2 i3 i4 i5; do
		_v=$(jsonfilter -e "@.pools[$_ci].nodes[$_nk].obfuscation.$_f" < "$S/cards.json" 2>/dev/null)
		[ -n "$_v" ] && uci set "network.$IFACE.awg_$_f=$_v"
	done
	uci -q delete "network.$PEER_SECTION"
	uci set "network.$PEER_SECTION=amneziawg_$IFACE"
	uci set "network.$PEER_SECTION.public_key=$_spk"
	uci set "network.$PEER_SECTION.endpoint_host=$_host"
	uci set "network.$PEER_SECTION.endpoint_port=$_port"
	uci set "network.$PEER_SECTION.allowed_ips=0.0.0.0/0"
	uci set "network.$PEER_SECTION.route_allowed_ips=$ROUTE"
	uci set "network.$PEER_SECTION.persistent_keepalive=$_ka"
	uci commit network
	printf '%s %s\n' "$_cid" "$_ep" > "$S/current"
}

up_iface() {
	# uci commit above wakes netifd's config reload; let it settle, then re-apply
	# explicitly. ifdown is asynchronous: wait until the device is really gone,
	# otherwise ifup races with the teardown and the interface ends up dead.
	sleep 2
	ifdown "$IFACE" >/dev/null 2>&1 || true
	_w=0
	while ip link show "$IFACE" >/dev/null 2>&1 && [ "$_w" -lt 6 ]; do
		sleep 1
		_w=$((_w + 1))
	done
	ifup "$IFACE" >/dev/null 2>&1 || true
	_i=0
	while [ "$_i" -lt 15 ]; do
		hs_fresh && return 0
		sleep 1
		_i=$((_i + 1))
	done
	return 1
}

try_card() { # try_card <idx> — bring up a working node of this card; 0 on handshake
	_ci=$1
	_n=$(card_nodes "$_ci")
	[ "${_n:-0}" -gt 0 ] || return 1
	_pinfo=$(ensure_peer "$_ci") || return $?
	_addr=${_pinfo%% *}
	_pid=${_pinfo#* }
	_start=0
	if [ "$(cut -d' ' -f1 "$S/current" 2>/dev/null)" = "$(jsonfilter -e "@.pools[$_ci].card_id" < "$S/cards.json")" ]; then
		# current card stopped answering: start from the NEXT node, not from the dead one
		_start=$(( ( $(cat "$S/node" 2>/dev/null || echo 0) + 1 ) % _n ))
	fi
	_j=0
	while [ "$_j" -lt "$_n" ]; do
		_k=$(( (_start + _j) % _n ))
		write_uci "$_ci" "$_k" "$_addr"
		if up_iface; then
			ep=$(cut -d' ' -f2 "$S/current")
			echo "$_k" > "$S/node"
			[ -n "$_pid" ] && echo "$_pid" > "$S/peer_id"
			log "tunnel up: $(card_name "$_ci") $ep (node $((_k + 1))/$_n)"
			return 0
		fi
		_j=$((_j + 1))
	done
	log "$(card_name "$_ci"): no node answered"
	return 1
}

install_cron() {
	[ "${FRKN_SYNC_NOCRON:-0}" = "1" ] && return 0
	_cron=/etc/crontabs/root
	mkdir -p /etc/crontabs
	touch "$_cron"
	if ! grep -q 'frkn-router-sync.sh sync' "$_cron" 2>/dev/null; then
		echo "*/5 * * * * $S/frkn-router-sync.sh sync >/dev/null 2>&1" >> "$_cron"
	fi
	/etc/init.d/cron enable 2>/dev/null || true
	/etc/init.d/cron restart 2>/dev/null || true
}

ensure_firewall() {
	[ "$FW" = "1" ] || return 0
	_zi=$(uci show firewall 2>/dev/null | sed -n "s/^firewall\.@zone\[\([0-9]*\)\]\.name='wan'$/\1/p" | head -1)
	if [ -z "$_zi" ]; then
		log "firewall: no 'wan' zone found — add $IFACE to a zone with masquerading manually"
		return 0
	fi
	case " $(uci -q get "firewall.@zone[$_zi].network") " in
		*" $IFACE "*) ;;
		*)
			uci add_list "firewall.@zone[$_zi].network=$IFACE"
			uci commit firewall
			/etc/init.d/firewall reload >/dev/null 2>&1 || true
			;;
	esac
}

drop_firewall() {
	_zi=$(uci show firewall 2>/dev/null | sed -n "s/^firewall\.@zone\[\([0-9]*\)\]\.name='wan'$/\1/p" | head -1)
	[ -n "$_zi" ] || return 0
	case " $(uci -q get "firewall.@zone[$_zi].network") " in
		*" $IFACE "*)
			uci del_list "firewall.@zone[$_zi].network=$IFACE"
			uci commit firewall
			/etc/init.d/firewall reload >/dev/null 2>&1 || true
			;;
	esac
}

cmd_setup() {
	[ -n "${1:-}" ] || die "usage: $SELF setup <UUID> [pool]"
	need_deps
	_sub=$(printf '%s' "$1" | sed 's#.*/##; s#^frkn://sub/##')
	printf '%s' "$_sub" | grep -Eq '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' \
		|| die "not a subscription UUID: $1"
	mkdir -p "$S"; chmod 700 "$S"
	printf '%s\n' "$_sub" > "$S/uuid"
	cp "$SELF" "$S/frkn-router-sync.sh"; chmod +x "$S/frkn-router-sync.sh"
	ensure_identity
	refresh_cards force

	_want=${2:-}
	_sel=""
	_others=""
	while IFS='|' read -r _i _cid _pool _name _nodes; do
		[ -n "$_cid" ] || continue
		if [ -n "$_want" ]; then
			case "$_pool:$_cid:$_name" in
				*"$_want"*) [ -n "$_sel" ] || _sel=$_i ;;
				*) ;;
			esac
		else
			case "$_cid" in
				*:prem:*) [ -n "$_others" ] || _others=$_i ;;
				*) [ -n "$_sel" ] || _sel=$_i ;;
			esac
		fi
	done <<EOF
$(valid_cards)
EOF
	[ -n "$_sel" ] || _sel=$_others
	[ -n "$_sel" ] || die "no usable servers in this subscription (check the key / grant in the cabinet)"

	# warn about another amneziawg interface created manually
	for _n in $(uci show network 2>/dev/null | sed -n "s/^network\.\([^.=]*\)\.proto='amneziawg'$/\1/p"); do
		[ "$_n" = "$IFACE" ] || log "note: another AmneziaWG interface '$_n' exists — disable it, two default routes will conflict"
	done

	ensure_firewall
	install_cron
	if try_card "$_sel"; then
		_cid=$(jsonfilter -e "@.pools[$_sel].card_id" < "$S/cards.json")
		echo "$_cid" > "$S/card"
		cmd_status
		return 0
	fi
	# current card failed — try the rest
	while IFS='|' read -r _i _cid _pool _name _nodes; do
		[ -n "$_cid" ] || continue
		[ "$_i" = "$_sel" ] && continue
		if try_card "$_i"; then
			echo "$_cid" > "$S/card"
			cmd_status
			return 0
		fi
	done <<EOF
$(valid_cards)
EOF
	die "no server answered (check the subscription and internet on the router)"
}

cmd_list() {
	[ -s "$S/cards.json" ] || die "not configured — run: $SELF setup <UUID>"
	_cur=$(cut -d' ' -f1 "$S/current" 2>/dev/null || true)
	_n=0
	while IFS='|' read -r _i _cid _pool _name _nodes; do
		[ -n "$_cid" ] || continue
		_n=$((_n + 1))
		_mark=" "
		[ "$_cid" = "$_cur" ] && _mark="*"
		printf '%s %2d. %-22s %-6s %s сервер(ов)  %s\n' "$_mark" "$_n" "$_name" "$_pool" "$_nodes" "$_cid"
	done <<EOF
$(valid_cards)
EOF
}

cmd_use() {
	[ -n "${1:-}" ] || die "usage: $SELF use <number|pool>"
	need_deps
	ensure_identity
	refresh_cards
	_arg=$(printf '%s' "$1" | sed 's/^#//')
	_sel=""
	_n=0
	while IFS='|' read -r _i _cid _pool _name _nodes; do
		[ -n "$_cid" ] || continue
		_n=$((_n + 1))
		if [ "$_arg" = "$_n" ] || [ "$_arg" = "$_pool" ] || [ "$_arg" = "$_cid" ] || [ "$_arg" = "$_name" ]; then
			_sel=$_i; _selcid=$_cid
		fi
	done <<EOF
$(valid_cards)
EOF
	[ -n "$_sel" ] || die "no such country/pool: $1 (see: $SELF list)"
	if try_card "$_sel"; then
		echo "$_selcid" > "$S/card"
		cmd_status
		return 0
	fi
	die "no node answered in that country — keeping the previous server"
}

cmd_sync() {
	[ -s "$S/uuid" ] || exit 0
	need_deps
	ensure_identity
	refresh_cards
	# healthy already?
	if hs_fresh; then
		exit 0
	fi
	# interface missing after boot or dead: try the current card first, then the rest
	_cur=$(cut -d' ' -f1 "$S/current" 2>/dev/null || cat "$S/card" 2>/dev/null || true)
	_sel=""
	while IFS='|' read -r _i _cid _pool _name _nodes; do
		[ -n "$_cid" ] || continue
		[ "$_cid" = "$_cur" ] && _sel=$_i
	done <<EOF
$(valid_cards)
EOF
	if [ -n "$_sel" ]; then
		try_card "$_sel" && exit 0
	fi
	while IFS='|' read -r _i _cid _pool _name _nodes; do
		[ -n "$_cid" ] || continue
		[ "$_i" = "$_sel" ] && continue
		if try_card "$_i"; then
			echo "$_cid" > "$S/card"
			exit 0
		fi
	done <<EOF
$(valid_cards)
EOF
	log "sync: no server answered"
	exit 1
}

cmd_status() {
	[ -s "$S/uuid" ] || die "not configured — run: $SELF setup <UUID>"
	_cid=$(cut -d' ' -f1 "$S/current" 2>/dev/null || true)
	_ep=$(cut -d' ' -f2 "$S/current" 2>/dev/null || true)
	_idx=$(card_idx "$_cid" 2>/dev/null || true)
	echo "subscription: $(cat "$S/uuid")"
	if [ -n "$_cid" ]; then
		echo "country:      $(card_name "$_idx") (${_cid##*:} / pool $(jsonfilter -e "@.pools[$_idx].pool" < "$S/cards.json" 2>/dev/null))"
		echo "server:       ${_ep:-?} (node $(($(cat "$S/node" 2>/dev/null || echo 0) + 1))/$(card_nodes "$_idx"))"
	fi
	_e=$(hs_epoch)
	if [ "${_e:-0}" -gt 0 ] 2>/dev/null; then
		echo "handshake:    $(( $(date +%s) - _e ))s ago"
	else
		echo "handshake:    none"
	fi
	awg show "$IFACE" 2>/dev/null | grep -E 'endpoint|latest handshake|transfer' | sed 's/^/  /' || true
}

cmd_remove() {
	_pid=$(cat "$S/peer_id" 2>/dev/null || true)
	ifdown "$IFACE" >/dev/null 2>&1 || true
	uci -q delete "network.$IFACE"
	uci -q delete "network.$PEER_SECTION"
	uci commit network
	drop_firewall
	sed -i '/frkn-router-sync.sh sync/d' /etc/crontabs/root 2>/dev/null || true
	/etc/init.d/cron restart 2>/dev/null || true
	if [ -n "$_pid" ] && [ -s "$S/uuid" ]; then
		ensure_identity 2>/dev/null || true
		api /v1/peers/delete "{\"subscription_id\":\"$(cat "$S/uuid")\",\"peer_id\":\"$_pid\"}" "$T/del.json" >/dev/null 2>&1 || true
	fi
	rm -rf "$S"
	echo "removed: interface $IFACE, cron line, state"
}

case "${1:-}" in
	setup)  cmd_setup "${2:-}" "${3:-}" ;;
	list)   cmd_list ;;
	use)    cmd_use "${2:-}" ;;
	sync)   cmd_sync ;;
	status) cmd_status ;;
	remove) cmd_remove ;;
	*) echo "usage: $SELF setup <UUID> [pool] | list | use <n|pool> | sync | status | remove" >&2; exit 1 ;;
esac
