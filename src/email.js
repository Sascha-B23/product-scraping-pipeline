import nodemailer from "nodemailer";
import { PRODUCT_NAME, PRODUCT_URL } from "./product-config.js";

function requiredSecret(env, name) {
  const value = env[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(
      `Required GitHub Actions secret ${name} is not configured.`,
    );
  }

  return value.trim();
}

export async function sendAvailabilityEmail(env = process.env) {
  const user = requiredSecret(env, "GMAIL_USER");
  const appPassword = requiredSecret(env, "GMAIL_APP_PASSWORD").replace(
    /\s/g,
    "",
  );
  const recipient = requiredSecret(env, "ALERT_TO");

  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: {
      user,
      pass: appPassword,
    },
  });

  await transporter.sendMail({
    from: user,
    to: recipient,
    subject: `${PRODUCT_NAME} is available`,
    text: `${PRODUCT_NAME} is available on More Nutrition:\n${PRODUCT_URL}`,
  });
}
