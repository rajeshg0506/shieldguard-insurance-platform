# Testing Guide

## Unit & Mocked API Tests
```powershell
cd backend
npm test
```
Uses Node's built-in `node:test`. Runs `test/core.test.js`, `test/api.test.js`, and `test/workflows.test.js`. `test/postgres.integration.test.js` skips safely unless `TEST_DATABASE_URL` (database name ending in `_test`) is provided.

## Real PostgreSQL Integration Tests
Always point `TEST_DATABASE_URL` at a **separate** `*_test` database (the test file refuses to run against `DATABASE_URL` or any database not ending in `_test`):
```powershell
$env:TEST_DATABASE_URL = "postgresql://USER:PASSWORD@localhost:5433/insurance_management_phase1_test"
cd backend
npm run prisma:migrate   # with DATABASE_URL set to the test DB
npm test
```

## Frontend Lint & Build
```powershell
cd frontend
npm run lint
npm run build
```

## Planned Additions
- Phase 2: 6-role × sensitive-route matrix, maker-checker, dual approval, IDOR tests on real PostgreSQL.
- Phase 3: Dashboard field-isolation tests per role.
- Phase 4: Signed synthetic Razorpay webhook & pricing/GST/free-look/claim lifecycle tests.
- Phase 6: Playwright browser E2E and k6/autocannon load tests.
