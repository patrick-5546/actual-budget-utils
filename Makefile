# Shortcuts for development tasks. Run `make help` for the list. The tools come
# from mise.toml (run `make setup` first) and package.json.

# Recipes run with bash, which fails on the first failing command, including
# inside a pipeline, and on unset variables. No suffix rules.
SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
.SUFFIXES:
.DEFAULT_GOAL := help

NPM ?= npm
NODE ?= node
BIN := node_modules/.bin

.PHONY: help setup doctor check format test \
	lint-ts typecheck lint-md lint-spell lint-gha format-ts format-md

help:
	@echo "Usage: make <target>"
	@echo ""
	@echo "Setup:"
	@echo "  setup       Install the mise tools and the locked npm packages"
	@echo "  doctor      Show each tool's version"
	@echo ""
	@echo "Check:"
	@echo "  check       Lint, type-check, and spell-check without changing files"
	@echo "  test        Run the unit tests"
	@echo "  format      Format TypeScript, JSON and Markdown, and apply safe lint fixes"
	@echo ""
	@echo "The CLI itself runs with: node src/cli.ts --help"

setup:
	mise install
	$(NPM) ci

doctor:
	@for tool in node npm rumdl typos actionlint zizmor; do \
		printf '%-11s ' "$$tool"; "$$tool" --version 2>/dev/null | head -n 1 || echo "not found"; \
	done
	@printf '%-11s ' biome; $(BIN)/biome --version 2>/dev/null || echo "not found (run make setup)"
	@printf '%-11s ' tsc; $(BIN)/tsc --version 2>/dev/null || echo "not found (run make setup)"

check: lint-ts typecheck lint-md lint-spell lint-gha

lint-ts:
	$(BIN)/biome ci .

typecheck:
	$(BIN)/tsc --noEmit -p .
	$(BIN)/tsc --noEmit -p src/gui/page

lint-md:
	rumdl check .

lint-spell:
	typos

lint-gha:
	actionlint
	zizmor .

format: format-ts format-md

format-ts:
	$(BIN)/biome check --write .

format-md:
	rumdl fmt .

test:
	$(NODE) --test 'src/**/*.test.ts'
