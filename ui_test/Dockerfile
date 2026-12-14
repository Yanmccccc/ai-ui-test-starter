FROM mcr.microsoft.com/playwright:v1.58.2-noble

ARG DEV_BROWSER_VERSION=0.2.9

RUN npm install --global "dev-browser@${DEV_BROWSER_VERSION}" \
    && dev-browser install \
    && dev-browser --help >/dev/null

WORKDIR /workspace

COPY package.json README.md TEST_CONVENTIONS.md AGENTS.md ./
COPY ui_test ./ui_test

ENV UI_TEST_DEV_BROWSER_COMMAND=dev-browser \
    UI_TEST_HEADLESS=1 \
    UI_TEST_BROWSER_NAME=ai-ui-test-container

CMD ["node", "ui_test/scripts/run_cases.mjs", "ui_test/cases", "--headless"]
