import { readFile, rename, writeFile } from "node:fs/promises";

// The old global boolean represented the original configured product.
const LEGACY_NOTIFICATION = {
  variantId: "51137534525712",
  productName: "White Chocolate",
  notified: true,
};

function validateIdentity(identity) {
  if (
    identity === null ||
    typeof identity !== "object" ||
    typeof identity.variantId !== "string" ||
    identity.variantId.trim() === "" ||
    typeof identity.productName !== "string" ||
    identity.productName.trim() === ""
  ) {
    throw new TypeError(
      "Notification identity requires a non-empty variantId and productName.",
    );
  }

  return {
    variantId: identity.variantId.trim(),
    productName: identity.productName.trim(),
  };
}

async function loadNotificationState(statePath) {
  const contents = await readFile(statePath, "utf8");
  let state;

  try {
    state = JSON.parse(contents);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(
        `Invalid notification state in ${statePath}: expected valid JSON. To reset it, use {"notifications":[]}.`,
        { cause: error },
      );
    }

    throw error;
  }

  if (state === null || typeof state !== "object" || Array.isArray(state)) {
    throw new Error(
      `Invalid notification state in ${statePath}: expected a JSON object with a "notifications" array.`,
    );
  }

  if (
    typeof state.notified === "boolean" &&
    !Array.isArray(state.notifications)
  ) {
    return {
      notifications: state.notified ? [{ ...LEGACY_NOTIFICATION }] : [],
    };
  }

  if (!Array.isArray(state.notifications)) {
    throw new Error(
      `Invalid notification state in ${statePath}: expected a "notifications" array.`,
    );
  }

  return {
    notifications: state.notifications.map((notification) => {
      if (
        notification === null ||
        typeof notification !== "object" ||
        typeof notification.variantId !== "string" ||
        notification.variantId.trim() === "" ||
        typeof notification.productName !== "string" ||
        notification.productName.trim() === "" ||
        typeof notification.notified !== "boolean"
      ) {
        throw new Error(
          `Invalid notification state in ${statePath}: each notification must contain a variantId, productName, and boolean notified property.`,
        );
      }

      return {
        variantId: notification.variantId.trim(),
        productName: notification.productName.trim(),
        notified: notification.notified,
      };
    }),
  };
}

function isNotifiedForIdentity(state, identity) {
  return state.notifications.some(
    (notification) =>
      notification.notified &&
      notification.variantId === identity.variantId &&
      notification.productName === identity.productName,
  );
}

export async function readNotificationState(statePath, requestedIdentity) {
  const identity = validateIdentity(requestedIdentity);
  const state = await loadNotificationState(statePath);
  return { notified: isNotifiedForIdentity(state, identity) };
}

export function shouldSendAlert(available, notified) {
  if (typeof available !== "boolean" || typeof notified !== "boolean") {
    throw new TypeError("Availability and notification state must be booleans.");
  }

  return available && !notified;
}

export async function sendAlertOnce({
  available,
  statePath,
  variantId,
  productName,
  sendEmail,
}) {
  const identity = validateIdentity({ variantId, productName });
  const state = await loadNotificationState(statePath);
  const notified = isNotifiedForIdentity(state, identity);
  if (!shouldSendAlert(available, notified)) {
    return false;
  }

  await sendEmail();

  const notifications = state.notifications.filter(
    (notification) =>
      notification.variantId !== identity.variantId ||
      notification.productName !== identity.productName,
  );
  notifications.push({ ...identity, notified: true });

  const temporaryPath = `${statePath}.${process.pid}.tmp`;
  await writeFile(
    temporaryPath,
    `${JSON.stringify({ notifications }, null, 2)}\n`,
    "utf8",
  );
  await rename(temporaryPath, statePath);
  return true;
}
