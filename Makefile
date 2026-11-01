PORT ?= 8000

.PHONY: dev test smoke

dev:
	@echo "Serving on http://localhost:$(PORT)/ (Ctrl-C to stop)"
	@python3 -m http.server $(PORT) --bind 127.0.0.1

test:
	node url.test.mjs
	node --test 'engine/test/*.test.mjs' 'transport/test/*.test.mjs' 'webgl/test/*.test.mjs'

# Needs a browser and a local port, so not part of `test`. In a sandbox that blocks local ports, it needs
# sandbox.network.allowLocalBinding: true or an approved run outside it.
smoke:
	node webgl/test/smoke.mjs
