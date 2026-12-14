.DEFAULT_GOAL := help
.PHONY: help start stop restart status url logs attach doctor init config install check

# Only make VAR=value reaches the script, as PW_<NAME>, and $(value) passes the text as typed,
# without expanding any $ in it. make exports variables of its command line and its environment
# to every recipe, so unexport keeps the plain names out of the script, which never reads them.
SETTINGS := DIR ROOT PROJECTS MODE EFFORT NAME SESSION ARGS ENV_DENY NODE WAIT LAST FOLLOW
$(foreach name,$(SETTINGS),$(if $(findstring command line,$(origin $(name))),$(eval export PW_$(name) := $$(value $(name)))))
unexport $(SETTINGS)

help start stop restart status url logs attach doctor init config:
	@bash scripts/pitwall.sh $@

install:
	npm ci
	@bash scripts/pitwall.sh init --ask
	@bash scripts/pitwall.sh doctor

check:
	npm run check
