import type { BrowserContext, Page } from "@playwright/test";
import { signInAs } from "../src/playwright.js";

declare const context: BrowserContext;
declare const page: Page;
const options = { baseURL: "http://localhost:3000" };

void signInAs(context, { template: "admin" }, options);
void signInAs(page, { userId: "user-1" }, options);
void signInAs<"admin" | "viewer">(context, { template: "admin" }, options);
// @ts-expect-error Template keys are checked when a key union is given.
void signInAs<"admin" | "viewer">(context, { template: "owner" }, options);
