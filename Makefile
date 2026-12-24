.PHONY: test test-js typecheck audit-core-release wasm check-wasm test-wasm wasm-release test-wasm-release

WASM_OUT ?= assets

test: test-js typecheck

test-js:
	npm test

typecheck:
	npm run typecheck

audit-core-release:
	./scripts/audit-core-release.sh

wasm:
	./scripts/build-wasm.sh "$(WASM_OUT)"

check-wasm:
	./scripts/check-wasm.sh "$(WASM_OUT)"

test-wasm:
	@set -eu; corpus=$$(mktemp); trap 'rm -f "$$corpus"' EXIT; \
	  MALT_TEST_CORPUS="$$corpus" ./scripts/build-wasm.sh "$(WASM_OUT)"; \
	  ./scripts/check-wasm.sh "$(WASM_OUT)"; \
	  ./scripts/test-wasm.sh "$(WASM_OUT)" "$$corpus"

wasm-release:
	./scripts/build-wasm-release.sh

test-wasm-release: wasm-release
	node scripts/test-wasm-release-adversarial.mjs dist/wasm-release
