---
"better-auth-devtools": minor
---

Support Better Auth 1.7 and add organization templates, session expiry, any-user switching, a Playwright `signInAs` helper, and a framework-agnostic panel.

- Test users can be created when the app configures `user.validateUserInfo` on Better Auth 1.7.
- The minimum Better Auth version is now 1.6.13. Deleting a managed user failed on 1.6.11 and 1.6.12.
- Templates accept `organization: { slug, name?, role? }` with the organization plugin. Switching activates the organization, and the panel can change the active one.
- The panel's **Expire** action expires the current session on the server without reloading the page.
- `switchToAnyUser: true` lists and switches to every user in the database.
- `better-auth-devtools/playwright` exports `signInAs` for end-to-end tests.
- `better-auth-devtools/vanilla` exports `mountBetterAuthDevtools`, which bundles React and works in any framework.
