.PHONY: test test-environment-core

test: test-environment-core

test-environment-core:
	PYTHONPATH=packages/environment-core/src python -m unittest discover -s packages/environment-core/tests -v
