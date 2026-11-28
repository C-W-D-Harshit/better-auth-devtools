import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { organization } from "better-auth/plugins";
import { devtools } from "better-auth-devtools";

const currentDir = dirname(fileURLToPath(import.meta.url));

export const dbFile = process.env.DEMO_DB_FILE ?? (
  process.env.NEXT_PHASE === "phase-production-build"
    ? ":memory:"
    : join(currentDir, "..", "demo.db")
);
export const db = new Database(dbFile);

export const devtoolsPlugin = devtools({
  enabled: true,
  templates: {
    admin: {
      label: "Admin",
      emailPattern: "admin+{{n}}@test.local",
      user: { role: "admin" },
      organization: { slug: "acme", name: "Acme", role: "owner" },
    },
    editor: {
      label: "Editor",
      emailPattern: "editor+{{n}}@test.local",
      user: { role: "editor" },
      organization: { slug: "acme", name: "Acme", role: "member" },
    },
    viewer: {
      label: "Viewer",
      emailPattern: "viewer+{{n}}@test.local",
      user: { role: "viewer" },
    },
  },
  editableFields: [
    {
      key: "role",
      label: "Role",
      type: "select",
      options: ["admin", "editor", "viewer"],
    },
  ],
  switchToAnyUser: true,
});

export const authOptions = {
  database: db,
  emailAndPassword: {
    enabled: true,
  },
  user: {
    additionalFields: {
      role: {
        type: /** @type {"string"} */ ("string"),
        defaultValue: "viewer",
        input: false,
      },
    },
  },
  plugins: [organization(), devtoolsPlugin],
};
