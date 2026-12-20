#!/bin/bash
set -eu
src=../hidrseekr-ios/HidrSeekr
tmp=$(mktemp -d)
trap 'rm -f "$tmp/reference" "$tmp/Location.swift"; rmdir "$tmp"' EXIT
sed '/^@MainActor/,$d' "$src/Location.swift" > "$tmp/Location.swift"
swiftc -module-cache-path /tmp/hs-swift-cache "$src"/{Game,Boundary,ChaseTrail}.swift "$tmp/Location.swift" scripts/reference.swift -o "$tmp/reference"
"$tmp/reference" > docs/fixtures/engine.json
