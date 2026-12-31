.DEFAULT_GOAL := help
.PHONY: help start stop restart status url logs attach doctor init config install check lint-sh

# Only make VAR=value reaches the script, as PW_<NAME>, and $(value) passes the text as typed,
# without expanding any $ in it. make exports variables of its command line and its environment
# to every recipe, so unexport keeps the plain names out of the script, which never reads them.
SETTINGS := DIR ROOT PROJECTS MODE EFFORT DEFAULT_HARNESS NAME SESSION ARGS ENV_DENY NODE WAIT LAST FOLLOW
$(foreach name,$(SETTINGS),$(if $(findstring command line,$(origin $(name))),$(eval export PW_$(name) := $$(value $(name)))))
unexport $(SETTINGS)

help start stop restart status url logs attach doctor init config:
	@bash scripts/pitwall.sh $@

install:
	npm ci
	@bash scripts/pitwall.sh init --ask
	@bash scripts/pitwall.sh doctor

# Skipped with a notice where shellcheck is not installed.
lint-sh:
	@if command -v shellcheck >/dev/null 2>&1; then \
		shellcheck scripts/*.sh test/helpers/stubs/*; \
	else \
		echo 'shellcheck not found, skipping the shell lint'; \
	fi

check:
	npm run check
