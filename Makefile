PORT ?= 8000

.PHONY: dev test smoke relay-bundle relay-setup relay-test

dev:
	@echo "Serving on http://localhost:$(PORT)/ (Ctrl-C to stop)"
	@python3 -m http.server $(PORT) --bind 127.0.0.1

test:
	node url.test.mjs
	node --test 'engine/test/*.test.mjs' 'transport/test/*.test.mjs' 'webgl/test/*.test.mjs' 'store/test/*.test.mjs'

# Needs a browser and a local port, so not part of `test`. In a sandbox that blocks local ports, it needs
# sandbox.network.allowLocalBinding: true or an approved run outside it.
smoke:
	node webgl/test/smoke.mjs

# Rebuilds vendor/relay-client.js (spacetimedb included) from the relay checkout.
relay-bundle:
	cd relay && bun install && bun build client/src/index.ts --target browser --format esm --outfile ../vendor/relay-client.js

# Local only: never publishes to maincloud. Assumes the local server in README.md is running.
relay-setup:
	cd relay/module && bun install
	spacetime publish -s local aaronp-relay --module-path relay/module -y
	spacetime call -s local aaronp-relay set_auth_disabled true

# Needs the local server above, set up with auth off, and a browser and a local port like `smoke`.
relay-test:
	node --test transport/test/relay-contract.mjs
	node webgl/test/relay-e2e.mjs
