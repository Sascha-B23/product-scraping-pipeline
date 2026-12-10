import { chromium, errors } from "playwright";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sendAvailabilityEmail } from "./email.js";
import {
  FALLBACK_PRODUCT_URL,
  PRODUCT_NAME,
  PRODUCT_PAGE_URL,
  PRODUCT_URL,
  VARIANT_ID,
} from "./product-config.js";
import { readNotificationState, sendAlertOnce } from "./notification-state.js";

export {
  FALLBACK_PRODUCT_URL,
  PRODUCT_NAME,
  PRODUCT_PAGE_URL,
  PRODUCT_URL,
  VARIANT_ID,
};

const PRODUCT_FORM_SELECTOR = 'form[action*="/cart/add"]';
const VARIANT_PICKER_SELECTOR = "variant-selects";
const VARIANT_CONTROLS_SELECTOR = [
  `${PRODUCT_FORM_SELECTOR} [name="id"]`,
  `${VARIANT_PICKER_SELECTOR} input[type="radio"]`,
  `${VARIANT_PICKER_SELECTOR} select`,
  `${VARIANT_PICKER_SELECTOR} [role="radio"]`,
].join(", ");
const CONTROLS_TIMEOUT_MS = 10_000;
const INITIAL_SELECTOR_WAIT_MS = 1_000;
const NAVIGATION_TIMEOUT_MS = 30_000;

function normalizeChoiceText(text) {
  return text
    .replace(/coming\s+soon/gi, " ")
    .replace(/nur verfügbar in:.*/gi, " ")
    .replace(/\b(limited|bestseller)\b/gi, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}

export function matchesProductOption(text, productName = PRODUCT_NAME) {
  return normalizeChoiceText(text) === normalizeChoiceText(productName);
}

export function parseRunOptions(args) {
  const options = {
    headless: true,
    byName: false,
    productName: PRODUCT_NAME,
    sendEmail: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--headed") {
      options.headless = false;
    } else if (arg === "--headless") {
      options.headless = true;
    } else if (arg === "--by-name") {
      options.byName = true;
    } else if (arg === "--send-email") {
      options.sendEmail = true;
    } else if (arg === "--product-name") {
      const productName = args[index + 1];
      if (!productName || productName.startsWith("--")) {
        throw new Error("--product-name requires a non-empty name.");
      }

      options.productName = productName.trim();
      options.byName = true;
      index += 1;
    } else {
      throw new Error(
        "Usage: node src/check-availability.js [--headed|--headless] [--by-name] [--product-name NAME] [--send-email]",
      );
    }
  }

  if (args.includes("--headed") && args.includes("--headless")) {
    throw new Error("Choose either --headed or --headless, not both.");
  }

  if (!options.productName) {
    throw new Error("--product-name requires a non-empty name.");
  }

  if (options.sendEmail && !options.byName) {
    throw new Error("--send-email can only be used with --by-name.");
  }

  return options;
}

export function parseHeadlessMode(args) {
  if (args.includes("--headed") && args.includes("--headless")) {
    throw new Error("Choose either --headed or --headless, not both.");
  }

  if (
    args.length > 1 ||
    args.some((arg) => !["--headed", "--headless"].includes(arg))
  ) {
    throw new Error(
      "Usage: node src/check-availability.js [--headed|--headless]",
    );
  }

  return !args.includes("--headed");
}

export function decideVariantAvailability(
  productSelected,
  unavailable,
  productName = PRODUCT_NAME,
) {
  if (typeof productSelected !== "boolean") {
    throw new TypeError("The configured product selection state is unknown.");
  }

  if (typeof unavailable !== "boolean") {
    throw new TypeError("The configured product availability state is unknown.");
  }

  if (!productSelected) {
    throw new Error(`The configured product ${productName} is not selected.`);
  }

  return !unavailable;
}

async function navigateToProduct(page, url) {
  let response;

  try {
    response = await page.goto(url, {
      waitUntil: "load",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
  } catch (error) {
    return { kind: "navigation-error", message: error.message };
  }

  if (!response || response.status() >= 400) {
    return {
      kind: "http-error",
      status: response ? response.status() : "no response",
    };
  }

  try {
    await page
      .locator(VARIANT_CONTROLS_SELECTOR)
      .first()
      .waitFor({ state: "attached", timeout: CONTROLS_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      return { kind: "controls-missing" };
    }

    throw error;
  }

  return { kind: "loaded" };
}

async function selectProductNameInPicker(picker, productName) {
  const radioInputs = picker.locator('input[type="radio"]');
  const radioOptions = await radioInputs.evaluateAll((inputs) =>
    inputs.map((input, index) => ({
      index,
      value: input.value,
      label: input.labels?.[0]?.textContent || "",
    })),
  );
  const matchingRadio = radioOptions.find(
    (option) =>
      matchesProductOption(option.value, productName) ||
      matchesProductOption(option.label, productName),
  );
  const matchingRadioIndex = matchingRadio?.index ?? -1;
  if (matchingRadioIndex >= 0) {
    const matchingRadio = radioInputs.nth(matchingRadioIndex);
    const matchingLabel = matchingRadio.locator(
      "xpath=ancestor::label[1]",
    );
    if (await matchingLabel.count()) {
      await matchingLabel.click();
    } else {
      await matchingRadio.check();
    }
    return true;
  }

  const selects = picker.getByRole("combobox");
  for (let index = 0; index < (await selects.count()); index += 1) {
    const select = selects.nth(index);
    const options = await select.locator("option").evaluateAll((items) =>
      items.map((option) => ({
        label: option.label.trim(),
        value: option.value,
      })),
    );
    const target = options.find((option) =>
      matchesProductOption(option.label, productName),
    );

    if (target) {
      await select.selectOption(target.value);
      return true;
    }
  }

  const options = picker.getByRole("option", {
    name: productName,
    exact: true,
  });
  if (await options.count()) {
    await options.first().click();
    return true;
  }

  const labels = picker.locator("label");
  const matchingLabelIndex = await labels.evaluateAll((items, name) => {
    const normalize = (text) =>
      text
        .replace(/coming\s+soon/gi, " ")
        .replace(/nur verfügbar in:.*/gi, " ")
        .replace(/\b(limited|bestseller)\b/gi, " ")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .toLowerCase();
    return items.findIndex(
      (label) => normalize(label.textContent || "") === normalize(name),
    );
  }, productName);
  if (matchingLabelIndex >= 0) {
    await labels.nth(matchingLabelIndex).click();
    return true;
  }

  const buttons = picker.getByRole("button", {
    name: productName,
    exact: true,
  });
  if (await buttons.count()) {
    await buttons.first().click();
    return true;
  }

  return false;
}

async function waitForProductNameOption(page, productName, timeout) {
  try {
    await page.waitForFunction(
      ({ pickerSelector, productName }) => {
        const element = document.querySelector(pickerSelector);
        if (!element) {
          return false;
        }

        const normalize = (text) =>
          text.replace(/\s+/g, " ").trim().toLowerCase();
        return Array.from(
          element.querySelectorAll(
            'label, button, [role="radio"], [role="option"], select option',
          ),
        ).some((choice) => {
          const isNativeOption = choice.tagName === "OPTION";
          return (
            normalize(
              `${choice.value || ""} ${choice.textContent || ""}`,
            ).includes(normalize(productName)) &&
            (isNativeOption || choice.getClientRects().length > 0)
          );
        });
      },
      {
        pickerSelector: VARIANT_PICKER_SELECTOR,
        productName,
      },
      { timeout },
    );
    return true;
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      return false;
    }

    throw error;
  }
}

async function dismissOptionalCookieConsent(page) {
  const consentGroup = page.getByRole("group", {
    name: /Consent Management Platform Interface/i,
  });
  if (!(await consentGroup.count())) {
    return false;
  }

  const rejectButton = consentGroup.getByRole("button", {
    name: /^(Ablehnen|Alle ablehnen|Reject|Reject all|Decline)$/i,
  });
  if (
    !(await rejectButton.count()) ||
    !(await rejectButton.first().isVisible())
  ) {
    return false;
  }

  await rejectButton.first().click({ timeout: CONTROLS_TIMEOUT_MS });
  return true;
}

async function dismissOptionalStoreSuggestion(page) {
  const closeButton = page.locator(
    "#PopupModal-us-store-suggestion[open] #ModalClose-us-store-suggestion",
  );
  if (!(await closeButton.count()) || !(await closeButton.isVisible())) {
    return false;
  }

  await closeButton.click({ timeout: CONTROLS_TIMEOUT_MS });
  return true;
}

async function openFlavorSelector(picker) {
  const toggle = picker.locator('button[aria-haspopup="listbox"]').first();
  if (
    !(await toggle.count()) ||
    (await toggle.getAttribute("aria-expanded")) === "true"
  ) {
    return;
  }

  await toggle.click({ timeout: CONTROLS_TIMEOUT_MS });
}

async function selectProductNameOnProductPage(page, productName) {
  const picker = page.locator(VARIANT_PICKER_SELECTOR);
  await picker.waitFor({ state: "attached", timeout: CONTROLS_TIMEOUT_MS });

  await dismissOptionalStoreSuggestion(page);
  let optionVisible = await waitForProductNameOption(
    page,
    productName,
    INITIAL_SELECTOR_WAIT_MS,
  );
  if (!optionVisible && (await dismissOptionalCookieConsent(page))) {
    optionVisible = await waitForProductNameOption(
      page,
      productName,
      INITIAL_SELECTOR_WAIT_MS,
    );
  }

  if (!optionVisible) {
    await dismissOptionalStoreSuggestion(page);
    await openFlavorSelector(picker);
    optionVisible = await waitForProductNameOption(
      page,
      productName,
      CONTROLS_TIMEOUT_MS,
    );
  }

  if (!optionVisible) {
    throw new Error(
      `Timed out waiting for ${productName} to appear in the product variant selector.`,
    );
  }

  await dismissOptionalStoreSuggestion(page);
  if (!(await selectProductNameInPicker(picker, productName))) {
    throw new Error(
      `Could not find an interactive ${productName} option in the product selector.`,
    );
  }
}

async function waitForNamedVariantSelection(page, productName) {
  await page.waitForFunction(
    ({ pickerSelector, productName }) => {
      const picker = document.querySelector(pickerSelector);
      if (!picker) {
        return false;
      }

      const selectedNames = [];

      for (const radio of picker.querySelectorAll(
        'input[type="radio"]:checked',
      )) {
        selectedNames.push(radio.value || "");
        selectedNames.push(radio.labels?.[0]?.textContent || "");
      }

      for (const select of picker.querySelectorAll("select")) {
        const option = select.selectedOptions[0];
        if (option) {
          selectedNames.push(option.value || "");
          selectedNames.push(option.textContent || "");
        }
      }

      for (const selected of picker.querySelectorAll(
        '[aria-checked="true"], [aria-selected="true"], [aria-pressed="true"]',
      )) {
        selectedNames.push(selected.textContent || "");
      }

      const normalizeChoice = (text) =>
        text
          .replace(/coming\s+soon/gi, " ")
          .replace(/nur verfügbar in:.*/gi, " ")
          .replace(/\b(limited|bestseller)\b/gi, " ")
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim()
          .toLowerCase();
      return selectedNames.some(
        (name) => normalizeChoice(name) === normalizeChoice(productName),
      );
    },
    {
      pickerSelector: VARIANT_PICKER_SELECTOR,
      productName,
    },
    { timeout: CONTROLS_TIMEOUT_MS },
  );
}

export async function readProductState(page, productName) {
  return page.evaluate(
    ({
      formSelector,
      pickerSelector,
      productName,
      expectedVariantId,
    }) => {
      const picker = document.querySelector(pickerSelector);
      const variantIds = Array.from(
        document.querySelectorAll(`${formSelector} [name="id"]`),
      )
        .map((control) => String(control.value || ""))
        .filter(Boolean);
      const queryVariantId = new URL(window.location.href).searchParams.get(
        "variant",
      );
      const variantId =
        queryVariantId ||
        variantIds.find((id) => id === expectedVariantId) ||
        variantIds[0] ||
        "";
      const selectedNames = [];
      let selectedProductUnavailable = false;
      const normalize = (text) =>
        text
          .replace(/coming\s+soon/gi, " ")
          .replace(/nur verfügbar in:.*/gi, " ")
          .replace(/\b(limited|bestseller)\b/gi, " ")
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim()
          .toLowerCase();
      const normalizedProductName = normalize(productName);
      const hasUnavailableStyle = (element) => {
        if (!element) {
          return false;
        }

        return [element, ...element.querySelectorAll("*")].some((item) => {
          const opacity = Number.parseFloat(
            window.getComputedStyle(item).opacity,
          );
          return (
            item.getAttribute("aria-disabled") === "true" ||
            item.classList.contains("opacity-60") ||
            opacity < 1
          );
        });
      };
      const hasUnavailableStatus = (element) => {
        if (!element) {
          return false;
        }

        return (
          element.getAttribute("data-variant-soldout") === "true" ||
          element.getAttribute("data-variant-comingsoon") === "true" ||
          element.getAttribute("aria-disabled") === "true" ||
          /coming\s+soon|ausverkauft|sold\s*out|nicht verfügbar|unavailable/i.test(
            element.innerText || element.textContent || "",
          ) ||
          hasUnavailableStyle(element)
        );
      };

      for (const radio of picker?.querySelectorAll(
        'input[type="radio"]:checked',
      ) || []) {
        const label = radio.labels?.[0];
        selectedNames.push(radio.value || "");
        selectedNames.push(label?.textContent || "");
        if (
          normalize(radio.value || "") === normalizedProductName ||
          normalize(label?.textContent || "") === normalizedProductName
        ) {
          selectedProductUnavailable ||= hasUnavailableStatus(radio) ||
            hasUnavailableStatus(label);
        }
      }

      for (const select of picker?.querySelectorAll("select") || []) {
        const option = select.selectedOptions[0];
        if (option) {
          selectedNames.push(option.value || "");
          selectedNames.push(option.textContent || "");
          if (
            normalize(option.value || "") === normalizedProductName ||
            normalize(option.textContent || "") === normalizedProductName
          ) {
            selectedProductUnavailable ||= hasUnavailableStatus(option);
          }
        }
      }

      for (const selected of picker?.querySelectorAll(
        '[aria-checked="true"], [aria-selected="true"], [aria-pressed="true"]',
      ) || []) {
        selectedNames.push(selected.textContent || "");
        if (normalize(selected.textContent || "") === normalizedProductName) {
          selectedProductUnavailable ||= hasUnavailableStatus(selected);
        }
      }

      const productSelected = selectedNames.some(
        (name) => normalize(name) === normalizedProductName,
      );
      const selectedFlavorControl = picker?.querySelector(
        'button[aria-haspopup="listbox"]',
      );
      const selectedControlUnavailable =
        hasUnavailableStatus(selectedFlavorControl);

      return {
        variantId,
        productSelected,
        controlsPresent: Boolean(picker || variantIds.length),
        unavailable:
          selectedProductUnavailable || selectedControlUnavailable,
      };
    },
    {
      formSelector: PRODUCT_FORM_SELECTOR,
      pickerSelector: VARIANT_PICKER_SELECTOR,
      productName,
      expectedVariantId: VARIANT_ID,
    },
  );
}

async function inspectCurrentProduct(
  page,
  { requireConfiguredId, productName = PRODUCT_NAME },
) {
  const state = await readProductState(page, productName);
  if (!state.controlsPresent) {
    return { kind: "controls-missing" };
  }

  if (requireConfiguredId && state.variantId !== VARIANT_ID) {
    return {
      kind: "variant-mismatch",
      observedVariantId: state.variantId || "unknown",
    };
  }

  if (!state.productSelected) {
    return {
      kind: "variant-mismatch",
      observedVariantId: state.variantId || "unknown",
    };
  }

  return {
    kind: "result",
    available: decideVariantAvailability(
      state.productSelected,
      state.unavailable,
      productName,
    ),
  };
}

function describeAttempt(attempt) {
  if (attempt.kind === "navigation-error") {
    return `navigation failed: ${attempt.message}`;
  }

  if (attempt.kind === "http-error") {
    return `HTTP status ${attempt.status}`;
  }

  if (attempt.kind === "variant-mismatch") {
    return `the configured variant was not selected (selected ID ${attempt.observedVariantId})`;
  }

  return "product variant controls did not render";
}

export async function checkVariantAvailability(page) {
  const primaryNavigation = await navigateToProduct(page, PRODUCT_URL);
  if (primaryNavigation.kind === "loaded") {
    const primary = await inspectCurrentProduct(page, {
      requireConfiguredId: true,
    });
    if (primary.kind === "result") {
      return primary.available;
    }
  }

  const fallbackNavigation = await navigateToProduct(
    page,
    FALLBACK_PRODUCT_URL,
  );
  if (fallbackNavigation.kind !== "loaded") {
    throw new Error(
      `Could not load the product page. The variant URL ${describeAttempt(primaryNavigation)}; the fallback URL ${describeAttempt(fallbackNavigation)}.`,
    );
  }

  await selectProductNameOnProductPage(page, PRODUCT_NAME);
  await waitForNamedVariantSelection(page, PRODUCT_NAME);
  const fallback = await inspectCurrentProduct(page, {
    requireConfiguredId: false,
    productName: PRODUCT_NAME,
  });

  if (fallback.kind !== "result") {
    throw new Error(
      `Selected ${PRODUCT_NAME} in the fallback selector, but its product controls could not be verified.`,
    );
  }

  return fallback.available;
}

export async function checkProductAvailabilityByName(page, productName) {
  if (typeof productName !== "string" || productName.trim() === "") {
    throw new Error("A product name is required for a name-based check.");
  }

  const requestedName = productName.trim();
  const navigation = await navigateToProduct(page, FALLBACK_PRODUCT_URL);
  if (navigation.kind !== "loaded") {
    throw new Error(
      `Could not load the product page for the name-based check: ${describeAttempt(navigation)}.`,
    );
  }

  await selectProductNameOnProductPage(page, requestedName);
  await waitForNamedVariantSelection(page, requestedName);
  const result = await inspectCurrentProduct(page, {
    requireConfiguredId: false,
    productName: requestedName,
  });

  if (result.kind !== "result") {
    throw new Error(
      `Selected ${requestedName} by name, but its product controls could not be verified.`,
    );
  }

  return result.available;
}

export async function sendNamedProductAlertIfAvailable(
  available,
  productName,
  emailSender = sendAvailabilityEmail,
) {
  if (typeof available !== "boolean") {
    throw new TypeError("Product availability must be a boolean.");
  }

  if (!available) {
    return false;
  }

  await emailSender(process.env, {
    productName,
    productUrl: FALLBACK_PRODUCT_URL,
  });
  return true;
}

async function main() {
  const options = parseRunOptions(process.argv.slice(2));
  if (options.byName) {
    const browser = await chromium.launch({ headless: options.headless });

    try {
      const page = await browser.newPage();
      const available = await checkProductAvailabilityByName(
        page,
        options.productName,
      );
      console.log(
        JSON.stringify({
          productName: options.productName,
          available,
          mode: "name-only",
        }),
      );
      if (options.sendEmail) {
        const emailSent = await sendNamedProductAlertIfAvailable(
          available,
          options.productName,
        );
        console.log(
          emailSent
            ? "Availability email sent; notification state was not changed."
            : "No email sent because the product is unavailable.",
        );
      }
    } finally {
      await browser.close();
    }
    return;
  }

  const statePath = resolve("notification-state.json");
  const notificationIdentity = {
    variantId: VARIANT_ID,
    productName: PRODUCT_NAME,
  };
  const state = await readNotificationState(statePath, notificationIdentity);

  if (state.notified) {
    console.log(
      `Variant ${VARIANT_ID} (${PRODUCT_NAME}) was already notified; skipping the availability check.`,
    );
    return;
  }

  const browser = await chromium.launch({ headless: options.headless });
  let available;

  try {
    const page = await browser.newPage();
    available = await checkVariantAvailability(page);
  } finally {
    await browser.close();
  }

  console.log(
    JSON.stringify({
      variantId: VARIANT_ID,
      productName: PRODUCT_NAME,
      available,
    }),
  );
  if (!available) {
    return;
  }

  const notificationSent = await sendAlertOnce({
    available,
    statePath,
    ...notificationIdentity,
    sendEmail: sendAvailabilityEmail,
  });
  console.log(
    notificationSent
      ? "Alert email sent and notification state saved."
      : "Alert was already recorded; no duplicate email was sent.",
  );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
