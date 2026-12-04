import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
} from "@/server/data-request-token";
import { createDataRequest, DATA_REQUEST_PRODUCTS, type Connectable } from "@/server/data-requests";

// WEB-061 d1. No database: (1) migration 0011 is text-checked to be ONE additive
// ADD COLUMN and nothing that deletes, updates or rewrites; (2) createDataRequest is run
// against a recording fake client to prove the INSERT mentions `product` only when a
// product is given (so the old statement, and a database without 0011, are untouched).

const ROOT = path.resolve(import.meta.dirname, "..");
const MIGRATION = "db/migrations/0011_data_request_product.sql";
const sql = readFileSync(path.join(ROOT, MIGRATION), "utf8");

/** The statements of the file with comments removed, split at semicolons, ignoring the DO block body. */
function statements(text: string): string[] {
  const withoutComments = text
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
  // The one DO $$ ... $$ block (schema pinning) contains semicolons of its own; collapse it.
  const collapsed = withoutComments.replace(/DO\s+\$\$[\s\S]*?\$\$/gi, () => "DO $$ <schema pinning> $$");
  return collapsed
    .split(";")
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter((statement) => statement.length > 0);
}

describe("migration 0011 is purely additive", () => {
  const all = statements(sql);

  it("contains exactly: BEGIN, the schema pinning block, ONE ADD COLUMN product, COMMIT", () => {
    expect(all).toEqual([
      "BEGIN",
      "DO $$ <schema pinning> $$",
      "ALTER TABLE data_requests ADD COLUMN IF NOT EXISTS product text NULL",
      "COMMIT",
    ]);
  });

  it("has no DROP, DELETE, UPDATE, TRUNCATE, ALTER TYPE, RENAME, constraint, index, policy or grant statement", () => {
    // Checked on the executable statements only (the header comment explains the rollback DROP).
    const executable = all.filter((statement) => !statement.startsWith("DO $$")).join("; ");
    for (const forbidden of [
      /\bDROP\b/i,
      /\bDELETE\b/i,
      /\bUPDATE\b/i,
      /\bTRUNCATE\b/i,
      /\bALTER\s+TYPE\b/i,
      /\bALTER\s+COLUMN\b/i,
      /\bRENAME\b/i,
      /\bCONSTRAINT\b/i,
      /\bCHECK\b/i,
      /\bDEFAULT\b/i,
      /\bNOT\s+NULL\b/i,
      /\bINDEX\b/i,
      /\bPOLICY\b/i,
      /\bGRANT\b/i,
      /\bREVOKE\b/i,
      /\bINSERT\b/i,
    ]) {
      expect(executable, String(forbidden)).not.toMatch(forbidden);
    }
  });

  it("states what it does not do and how to roll back, in its header", () => {
    expect(sql).toMatch(/deletes nothing, updates nothing, drops nothing/);
    expect(sql).toMatch(/Rollback \(manual/);
  });
});

describe("createDataRequest: the INSERT names `product` only when the request has one", () => {
  type Call = { sql: string; values: unknown[] };

  function fakePool(calls: Call[]): Connectable {
    const client = {
      query: async (text: string, values: unknown[] = []) => {
        calls.push({ sql: text, values });
        if (/requests_window/.test(text)) {
          return { rows: [{ requests_window: 0, pending_request: 0, waiting_deferred: 0, dead_requests: 0 }] };
        }
        if (/AS accepted/.test(text)) return { rows: [{ accepted: 0 }] };
        if (/lower\(btrim\(email\)\)/.test(text)) return { rows: [] };
        if (/INSERT INTO data_requests/.test(text)) return { rows: [{ id: values[0] }] };
        return { rows: [] };
      },
      release: () => {},
    };
    return { connect: async () => client as never };
  }

  beforeEach(() => {
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-12-current";
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-current-data-request-secret-32-bytes";
    delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV];
    delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
  });

  afterEach(() => {
    delete process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV];
    delete process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV];
  });

  const inserts = (calls: Call[]) => calls.filter((call) => /INSERT INTO data_requests/.test(call.sql));

  it("without a product the statement and its eight values are exactly the original", async () => {
    const calls: Call[] = [];
    await createDataRequest(fakePool(calls), { email: "A@B.co", requestType: "delete" }, { now: new Date("2026-12-04T10:00:00Z") });
    const [insert] = inserts(calls);
    expect(insert).toBeDefined();
    expect(insert.sql).not.toMatch(/product/i);
    expect(insert.sql).toContain("VALUES ($1,$2,$3,'pending',$4,$5,$6,$7,$8)");
    expect(insert.values).toHaveLength(8);
  });

  it.each(DATA_REQUEST_PRODUCTS)("with product %s the column and a ninth value are added", async (product) => {
    const calls: Call[] = [];
    await createDataRequest(fakePool(calls), { email: "a@b.co", requestType: "delete", product }, { now: new Date("2026-12-04T10:00:00Z") });
    const [insert] = inserts(calls);
    expect(insert.sql).toMatch(/created_at, product\s*\)/);
    expect(insert.sql).toContain("VALUES ($1,$2,$3,'pending',$4,$5,$6,$7,$8,$9)");
    expect(insert.values).toHaveLength(9);
    expect(insert.values[8]).toBe(product);
  });

  it("the other statements of the request never mention the column", async () => {
    const calls: Call[] = [];
    await createDataRequest(fakePool(calls), { email: "a@b.co", requestType: "delete", product: "motion" }, { now: new Date("2026-12-04T10:00:00Z") });
    const others = calls.filter((call) => !/INSERT INTO data_requests/.test(call.sql));
    expect(others.length).toBeGreaterThan(0);
    for (const call of others) expect(call.sql).not.toMatch(/\bproduct\b/i);
  });
});
