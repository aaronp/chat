PORT ?= 8000

.PHONY: dev test smoke html-smoke relay-bundle qr-bundle relay-test publish version bump-major bump-minor bump-patch

dev:
	@echo "Serving on http://localhost:$(PORT)/ (Ctrl-C to stop)"
	@python3 serve.py $(PORT)

test:
	node url.test.mjs
	node --test 'engine/test/*.test.mjs' 'transport/test/*.test.mjs' 'webgl/test/*.test.mjs' 'store/test/*.test.mjs' 'cli/test/*.test.mjs' site.test.mjs

# Needs a browser and a local port, so not part of `test`. In a sandbox that blocks local ports, it needs
# sandbox.network.allowLocalBinding: true or an approved run outside it.
smoke:
	node webgl/test/smoke.mjs

# The HTML page at phone size, two people in one room. Needs the parent's local server (`cd .. && make dev`), and a
# browser and a local port, like `relay-test`.
html-smoke:
	node html/test/smoke.mjs

# Rebuilds vendor/relay-client.js (spacetimedb included) from the parent relay checkout.
relay-bundle:
	cd .. && bun install && bun build client/src/index.ts --target browser --format esm --outfile chat/vendor/relay-client.js

# Bundles the qrcode package's browser build to vendor/qrcode.js (ESM, exports toDataURL). Installs it in a fresh
# temp dir, so the chat gets no package.json.
qr-bundle:
	d=$$(mktemp -d "$${TMPDIR:-/tmp}/qrcode.XXXXXX") && cd $$d && echo 'export { toDataURL } from "qrcode";' > entry.mjs && bun add qrcode@1.5.4 && \
		bun build entry.mjs --target browser --format esm --minify --outfile $(CURDIR)/vendor/qrcode.js

# Needs the parent's local server (`cd .. && make dev`: ws://127.0.0.1:3025, aaronp-relay), and a browser and a
# local port like `smoke`. Rooms need no setup.
relay-test:
	node --test transport/test/relay-contract.mjs
	node webgl/test/relay-e2e.mjs

# Needs `npm login` once.
publish:
	npm publish --access public

# The chat CLI's version (package.json); `bump-*` raise it without a git tag, then `make publish`.
version:
	@node -p "require('./package.json').version"

bump-major bump-minor bump-patch:
	@npm version $(@:bump-%=%) --no-git-tag-version
