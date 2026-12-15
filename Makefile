.PHONY: test test-environment-core test-platform-core test-acp-adapter test-playwright-adapter test-windows-uia-adapter

test: test-environment-core test-platform-core test-acp-adapter test-playwright-adapter test-windows-uia-adapter

test-environment-core:
	PYTHONPATH=packages/environment-core/src:packages/adapters/playwright/src python -m unittest discover -s packages/environment-core/tests -v

test-platform-core:
	PYTHONPATH=packages/platform-core/src python -m unittest discover -s packages/platform-core/tests -v

test-acp-adapter:
	PYTHONPATH=packages/adapters/acp/src python -m unittest discover -s packages/adapters/acp/tests -v

test-playwright-adapter:
	PYTHONPATH=packages/environment-core/src:packages/adapters/playwright/src python -m unittest discover -s packages/adapters/playwright/tests -v

test-windows-uia-adapter:
	PYTHONPATH=packages/environment-core/src:packages/adapters/windows-uia/src python -m unittest discover -s packages/adapters/windows-uia/tests -v
