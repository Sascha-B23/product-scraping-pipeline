import assert from "node:assert/strict";
import test from "node:test";
import { chromium, errors } from "playwright";
import {
  checkVariantAvailability,
  checkProductAvailabilityByName,
  decideVariantAvailability,
  FALLBACK_PRODUCT_URL,
  matchesProductOption,
  parseHeadlessMode,
  parseRunOptions,
  PRODUCT_URL,
  PRODUCT_NAME,
  readProductState,
  sendNamedProductAlertIfAvailable,
  VARIANT_ID,
} from "../src/check-availability.js";
import {
  readNotificationState,
  sendAlertOnce,
  shouldSendAlert,
} from "../src/notification-state.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_IDENTITY = {
  variantId: "test-variant-1",
  productName: "Test Flavor",
};

function createPage(
  statuses,
  observation,
  optionName = PRODUCT_NAME,
  {
    cookieConsent = false,
    selectorInitiallyCollapsed = false,
    storeSuggestion = false,
  } = {},
) {
  const visitedUrls = [];
  const observations = Array.isArray(observation)
    ? [...observation]
    : [observation];
  const actions = [];
  let selectorOpen = !selectorInitiallyCollapsed;
  let cookieDismissed = false;
  let storeSuggestionDismissed = false;
  let consentGroupLookups = 0;

  function makeLocator(selector) {
    return {
      count: async () =>
        selector === "variant-selects" ||
        selector === 'button[aria-haspopup="listbox"]' ||
        selector === "xpath=ancestor::label[1]" ||
        (selector ===
          "#PopupModal-us-store-suggestion[open] #ModalClose-us-store-suggestion" &&
          storeSuggestion &&
          !storeSuggestionDismissed)
          ? 1
          : 0,
      first() {
        return makeLocator(selector);
      },
      nth() {
        return makeLocator(selector);
      },
      waitFor: async () => {},
      click: async () => {
        if (
          selector ===
          "#PopupModal-us-store-suggestion[open] #ModalClose-us-store-suggestion"
        ) {
          storeSuggestionDismissed = true;
          actions.push("dismiss-store-suggestion");
        } else if (selector === 'button[aria-haspopup="listbox"]') {
          selectorOpen = true;
          actions.push("open-flavor-selector");
        }
      },
      isVisible: async () =>
        selector ===
          "#PopupModal-us-store-suggestion[open] #ModalClose-us-store-suggestion" &&
        storeSuggestion &&
        !storeSuggestionDismissed,
      check: async () => {},
      getAttribute: async (name) =>
        selector === 'button[aria-haspopup="listbox"]' &&
        name === "aria-expanded"
          ? String(selectorOpen)
          : null,
      evaluateAll: async () =>
        selector === 'input[type="radio"]'
          ? [{ index: 0, value: optionName, label: "" }]
          : [],
      locator(childSelector) {
        return makeLocator(childSelector);
      },
      filter() {
        return this;
      },
      getByText() {
        return makeLocator("text");
      },
      getByRole(role, options = {}) {
        if (role === "radio" && options.name === PRODUCT_NAME) {
          return {
            count: async () => 1,
            first() {
              return this;
            },
            check: async () => {},
          };
        }

        return makeLocator(`${role}:${options.name}`);
      },
    };
  }

  return {
    visitedUrls,
    actions,
    get cookieDismissed() {
      return cookieDismissed;
    },
    get consentGroupLookups() {
      return consentGroupLookups;
    },
    get selectorOpen() {
      return selectorOpen;
    },
    get storeSuggestionDismissed() {
      return storeSuggestionDismissed;
    },
    async goto(url) {
      visitedUrls.push(url);
      return { status: () => statuses.shift() };
    },
    locator(selector) {
      return makeLocator(selector);
    },
    async waitForFunction(_callback, options) {
      if (options?.pickerSelector === "variant-selects" && !selectorOpen) {
        throw new errors.TimeoutError("The flavor selector is collapsed.");
      }
    },
    async evaluate() {
      return observations.shift();
    },
    getByRole(role, options = {}) {
      if (
        role === "group" &&
        cookieConsent &&
        !cookieDismissed &&
        options.name instanceof RegExp &&
        options.name.test("Consent Management Platform Interface")
      ) {
        return {
          count: async () => 1,
          getByRole(innerRole, innerOptions = {}) {
            if (
              innerRole === "button" &&
              innerOptions.name instanceof RegExp &&
              innerOptions.name.test("Ablehnen")
            ) {
              return {
                count: async () => 1,
                first() {
                  return this;
                },
                isVisible: async () => true,
                click: async () => {
                  cookieDismissed = true;
                  actions.push("reject-cookie-consent");
                },
              };
            }

            return makeLocator(`${innerRole}:${innerOptions.name}`);
          },
        };
      }

      if (role === "group") {
        consentGroupLookups += 1;
      }
      return makeLocator(`${role}:${options.name}`);
    },
  };
}

test("availability is based on the selected product's unavailable state", () => {
  assert.equal(decideVariantAvailability(true, false), true);
  assert.equal(decideVariantAvailability(true, true), false);
  assert.throws(() => decideVariantAvailability(false, false), /not selected/);
});

test("ignores a visible Coming Soon badge belonging to an unselected flavor", async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  await page.setContent(`
    <variant-selects>
      <button type="button" aria-haspopup="listbox">
        <span>Limited Milky Cream Cake</span>
        <span data-badge-text="coming-soon" style="display: none">Coming Soon</span>
      </button>
      <label>
        <input type="radio" name="flavor" value="Milky Cream Cake" checked>
        <span>Limited Milky Cream Cake</span>
      </label>
      <label>
        <input type="radio" name="flavor" value="White Chocolate">
        <span data-badge-text="coming-soon">Coming Soon White Chocolate</span>
      </label>
    </variant-selects>
    <form action="/cart/add"><input name="id" value="variant-id"></form>
  `);

  const state = await readProductState(page, "Milky Cream Cake");
  assert.equal(state.productSelected, true);
  assert.equal(state.unavailable, false);
});

test("treats grayed-out and sold-out selected options as unavailable", async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  await page.setContent(`
    <variant-selects>
      <button type="button" aria-haspopup="listbox">Vanillekipferl</button>
      <label data-variant-soldout="false" data-variant-comingsoon="false">
        <input type="radio" name="flavor" value="Vanillekipferl" checked>
        <div class="opacity-60">Product image</div>
        <span class="text-secondary">Vanillekipferl</span>
      </label>
    </variant-selects>
  `);

  const state = await readProductState(page, "Vanillekipferl");
  assert.equal(state.productSelected, true);
  assert.equal(state.unavailable, true);

  await page.setContent(`
    <variant-selects>
      <button type="button" aria-haspopup="listbox">Vanillekipferl</button>
      <label data-variant-soldout="true" data-variant-comingsoon="false">
        <input type="radio" name="flavor" value="Vanillekipferl" checked>
        <span>Ausverkauft</span>
        <span>Vanillekipferl</span>
      </label>
    </variant-selects>
  `);

  const soldOutState = await readProductState(page, "Vanillekipferl");
  assert.equal(soldOutState.unavailable, true);
});

test("product-name matching ignores badges but rejects similar flavors", () => {
  assert.equal(matchesProductOption(`Coming Soon ⏳ ${PRODUCT_NAME}`), true);
  assert.equal(matchesProductOption(`Morezipan ${PRODUCT_NAME}`), false);
  assert.equal(matchesProductOption(`${PRODUCT_NAME} Lebkuchen`), false);
  assert.equal(
    matchesProductOption("Coming Soon Milky Cream Cake", "Milky Cream Cake"),
    true,
  );
});

test("name-only checks navigate directly to the base page without using the ID URL", async () => {
  const page = createPage(
    [200],
    {
      controlsPresent: true,
      variantId: "selected-by-name",
      productSelected: true,
      unavailable: false,
    },
    "Milky Cream Cake",
  );

  assert.equal(
    await checkProductAvailabilityByName(page, "Milky Cream Cake"),
    true,
  );
  assert.deepEqual(page.visitedUrls, [FALLBACK_PRODUCT_URL]);
  assert.equal(page.consentGroupLookups, 0);
});

test("rejects optional cookies and retries the collapsed flavor selector", async () => {
  const page = createPage(
    [200],
    {
      controlsPresent: true,
      variantId: "selected-by-name",
      productSelected: true,
      unavailable: false,
    },
    "Milky Cream Cake",
    { cookieConsent: true, selectorInitiallyCollapsed: true },
  );

  assert.equal(
    await checkProductAvailabilityByName(page, "Milky Cream Cake"),
    true,
  );
  assert.equal(page.cookieDismissed, true);
  assert.equal(page.selectorOpen, true);
  assert.deepEqual(page.actions, [
    "reject-cookie-consent",
    "open-flavor-selector",
  ]);
});

test("closes the store suggestion that blocks the collapsed flavor selector", async () => {
  const page = createPage(
    [200],
    {
      controlsPresent: true,
      variantId: "selected-by-name",
      productSelected: true,
      unavailable: false,
    },
    "Milky Cream Cake",
    { selectorInitiallyCollapsed: true, storeSuggestion: true },
  );

  assert.equal(
    await checkProductAvailabilityByName(page, "Milky Cream Cake"),
    true,
  );
  assert.equal(page.storeSuggestionDismissed, true);
  assert.deepEqual(page.actions, [
    "dismiss-store-suggestion",
    "open-flavor-selector",
  ]);
});

test("uses one fallback navigation if the primary page is unavailable", async () => {
  const page = createPage([503, 200], {
    controlsPresent: true,
    variantId: "selected-from-name",
    productSelected: true,
    unavailable: false,
  });

  assert.equal(await checkVariantAvailability(page), true);
  assert.deepEqual(page.visitedUrls, [PRODUCT_URL, FALLBACK_PRODUCT_URL]);
});

test("does not navigate to fallback when the configured variant is selected", async () => {
  const page = createPage([200], {
    controlsPresent: true,
    variantId: VARIANT_ID,
    productSelected: true,
    unavailable: true,
  });

  assert.equal(await checkVariantAvailability(page), false);
  assert.deepEqual(page.visitedUrls, [PRODUCT_URL]);
});

test("uses the name selector fallback when the configured ID is not selected", async () => {
  const page = createPage(
    [200, 200],
    [
      {
        controlsPresent: true,
        variantId: "different-variant",
        productSelected: false,
        unavailable: false,
      },
      {
        controlsPresent: true,
        variantId: "selected-by-name",
        productSelected: true,
        unavailable: false,
      },
    ],
  );

  assert.equal(await checkVariantAvailability(page), true);
  assert.deepEqual(page.visitedUrls, [PRODUCT_URL, FALLBACK_PRODUCT_URL]);
});

test("headless mode is the default and can be explicitly selected", () => {
  assert.equal(parseHeadlessMode([]), true);
  assert.equal(parseHeadlessMode(["--headless"]), true);
  assert.equal(parseHeadlessMode(["--headed"]), false);
});

test("parses a name-based check as check-only product-name mode", () => {
  assert.deepEqual(
    parseRunOptions([
      "--by-name",
      "--product-name",
      "Milky Cream Cake",
      "--headed",
    ]),
    {
      headless: false,
      byName: true,
      productName: "Milky Cream Cake",
      sendEmail: false,
    },
  );
  assert.deepEqual(
    parseRunOptions(["--by-name", "--send-email"]),
    {
      headless: true,
      byName: true,
      productName: PRODUCT_NAME,
      sendEmail: true,
    },
  );
  assert.throws(
    () => parseRunOptions(["--send-email"]),
    /only be used with --by-name/,
  );
  assert.throws(() => parseRunOptions(["--product-name"]), /requires/);
});

test("manual named-product email sends only when available and does not use state", async () => {
  const sentEmails = [];
  const emailSender = async (...args) => sentEmails.push(args);

  assert.equal(
    await sendNamedProductAlertIfAvailable(
      false,
      "Milky Cream Cake",
      emailSender,
    ),
    false,
  );
  assert.equal(sentEmails.length, 0);

  assert.equal(
    await sendNamedProductAlertIfAvailable(
      true,
      "Milky Cream Cake",
      emailSender,
    ),
    true,
  );
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0][1].productName, "Milky Cream Cake");
  assert.equal(sentEmails[0][1].productUrl, FALLBACK_PRODUCT_URL);
});

test("rejects conflicting or unknown browser mode options", () => {
  assert.throws(
    () => parseHeadlessMode(["--headed", "--headless"]),
    /Choose either/,
  );
  assert.throws(() => parseHeadlessMode(["--slow-mo"]), /Usage:/);
});

test("notification decision requires availability and an unnotified state", () => {
  assert.equal(shouldSendAlert(true, false), true);
  assert.equal(shouldSendAlert(false, false), false);
  assert.equal(shouldSendAlert(true, true), false);
});

async function createNotificationState(t, initialState = { notifications: [] }) {
  const directory = await mkdtemp(join(tmpdir(), "availability-alert-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const statePath = join(directory, "notification-state.json");
  await writeFile(
    statePath,
    typeof initialState === "string"
      ? initialState
      : JSON.stringify(initialState),
    "utf8",
  );
  return statePath;
}

test("records notification only after the email sender succeeds", async (t) => {
  const statePath = await createNotificationState(t);
  let sendCount = 0;

  await assert.rejects(
    sendAlertOnce({
      available: true,
      statePath,
      ...TEST_IDENTITY,
      sendEmail: async () => {
        sendCount += 1;
        throw new Error("SMTP send failed");
      },
    }),
    /SMTP send failed/,
  );
  assert.deepEqual(
    await readNotificationState(statePath, TEST_IDENTITY),
    { notified: false },
  );
  assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), {
    notifications: [],
  });

  assert.equal(
    await sendAlertOnce({
      available: true,
      statePath,
      ...TEST_IDENTITY,
      sendEmail: async () => {
        sendCount += 1;
      },
    }),
    true,
  );
  assert.equal(sendCount, 2);
  assert.deepEqual(
    await readNotificationState(statePath, TEST_IDENTITY),
    { notified: true },
  );
  assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), {
    notifications: [{ ...TEST_IDENTITY, notified: true }],
  });
});

test("notification state is isolated by both variant ID and product name", async (t) => {
  const secondIdentity = {
    variantId: TEST_IDENTITY.variantId,
    productName: "Another Flavor",
  };
  const thirdIdentity = {
    variantId: "test-variant-2",
    productName: TEST_IDENTITY.productName,
  };
  const statePath = await createNotificationState(t);
  let sendCount = 0;

  for (const identity of [TEST_IDENTITY, secondIdentity, thirdIdentity]) {
    assert.equal(
      await sendAlertOnce({
        available: true,
        statePath,
        ...identity,
        sendEmail: async () => {
          sendCount += 1;
        },
      }),
      true,
    );
  }

  assert.equal(sendCount, 3);
  assert.equal(
    await sendAlertOnce({
      available: true,
      statePath,
      ...TEST_IDENTITY,
      sendEmail: async () => {
        sendCount += 1;
      },
    }),
    false,
  );
  assert.equal(sendCount, 3);
  assert.deepEqual(
    await readNotificationState(statePath, TEST_IDENTITY),
    { notified: true },
  );
  assert.deepEqual(
    await readNotificationState(statePath, secondIdentity),
    { notified: true },
  );
  assert.deepEqual(
    await readNotificationState(statePath, thirdIdentity),
    { notified: true },
  );
});

test("migrates the legacy boolean state and reports empty files clearly", async (t) => {
  const legacyStatePath = await createNotificationState(t, { notified: true });
  assert.deepEqual(
    await readNotificationState(legacyStatePath, {
      variantId: "51137534525712",
      productName: "White Chocolate",
    }),
    { notified: true },
  );
  assert.deepEqual(
    await readNotificationState(legacyStatePath, TEST_IDENTITY),
    { notified: false },
  );

  const emptyStatePath = await createNotificationState(t, "");
  await assert.rejects(
    readNotificationState(emptyStatePath, TEST_IDENTITY),
    /expected valid JSON/,
  );
});
