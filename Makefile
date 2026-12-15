.PHONY: test test-environment-core test-platform-core test-playwright-adapter

test: test-environment-core test-platform-core test-playwright-adapter

test-environment-core:
	PYTHONPATH=packages/environment-core/src:packages/adapters/playwright/src python -m unittest discover -s packages/environment-core/tests -v

test-platform-core:
	PYTHONPATH=packages/platform-core/src python -m unittest discover -s packages/platform-core/tests -v

test-playwright-adapter:
	PYTHONPATH=packages/environment-core/src:packages/adapters/playwright/src python -m unittest discover -s packages/adapters/playwright/tests -v
