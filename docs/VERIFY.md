# Verify Metabase to Sheets in a live spreadsheet

Run `npm run verify` first. Automated tests cover manifest scopes, site build output, URL and form validation without global `URL`, sidebar field preservation, negative responses, edge cases (zero rows, large multi-chunk syncs, formula-like values, blank and duplicate column names, schema shrink, renamed tabs, cell budget), and licence caching.

Use this checklist only after changes that touch Apps Script runtime behaviour, the sidebar, or Metabase requests.

## Prerequisites

- `npm run verify` passes
- `clasp` is already logged in on the machine pushing to the test project
- `.clasp.json` points at a bound Apps Script project for a throwaway test sheet, never a production sheet
- A public https test Metabase with a non-production API key and a known question ID (a temporary tunnel to a local test Metabase is fine)

## Live spreadsheet steps

1. From the repo root run `clasp push -f`.
2. Open the bound test spreadsheet in Google Sheets and reload it if the sidebar was already open.
3. Open **Metabase to Sheets -> Open**.
4. Enter the test Metabase https site URL, API key, question ID, and target sheet, click **Save** (expect `Saved.`), then click **Sync now** (expect rows from A1 and an updated last-sync status).
5. Optional: save a schedule, confirm it saves, then set it back to **Manual only**.

## Security and privacy boundaries

- Do not sign into Google from the shared box browser for publish or billing work. Live sheet tests may use an already-authorised `clasp` session.
- Never push Apps Script to a live project, deploy, or test with production spreadsheet or Metabase data.
