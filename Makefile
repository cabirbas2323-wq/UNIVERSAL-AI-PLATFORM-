.PHONY: test test-environment-core test-playwright-adapter

test: test-environment-core test-playwright-adapter

test-environment-core:
	PYTHONPATH=packages/environment-core/src:packages/adapters/playwright/src python -m unittest discover -s packages/environment-core/tests -v

test-playwright-adapter:
	PYTHONPATH=packages/environment-core/src:packages/adapters/playwright/src python -m unittest discover -s packages/adapters/playwright/tests -v
