# V12 e2e failures to fix (lead run, layout.spec + states.spec + maintenance.spec)

## maintenance.spec.ts mobile, line 124: strict-mode: getByRole('heading', {name:'Maintenance Requests'}) also matches h3 'No maintenance requests' -> use exact: true

## layout + states details
Layout violations in "tenant portal active lease with stress content" (320px, light, en-XA): [
  {
    "rule": "text-overflow",
    "selector": "h2.card__title",
    "detail": "scroll 118 > client 53"
  }
]
  x  2013 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenant portal active lease with stress content light lng=en-XA (2.1s)
  x  2014 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenant portal active lease with stress content light lng=en-XA (2.1s)
  ok 2015 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenant portal active lease with stress content dark lng=en (2.2s)
  ok 2016 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenant portal active lease with stress content dark lng=en (2.2s)
Layout violations in "tenant portal active lease with stress content" (320px, dark, en-XA): [
  x  2017 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenant portal active lease with stress content dark lng=en-XA (2.1s)
--
  x  2018 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenant portal active lease with stress content dark lng=en-XA (2.1s)
  ok 2019 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenants directory list with stress content light lng=en (2.1s)
  ok 2020 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenants directory list with stress content light lng=en (2.2s)
  ok 2021 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenants directory list with stress content light lng=en-XA (2.1s)
  ok 2022 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenants directory list with stress content light lng=en-XA (2.1s)
  ok 2023 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenants directory list with stress content dark lng=en (1.6s)
  ok 2024 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenants directory list with stress content dark lng=en (2.1s)
  ok 2025 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenants directory list with stress content dark lng=en-XA (2.1s)
  ok 2027 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › create lease stepper dialog with stress content light lng=en (2.1s)
  ok 2026 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenants directory list with stress content dark lng=en-XA (2.1s)
  ok 2029 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › create lease stepper dialog with stress content light lng=en (2.1s)
  ok 2028 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › create lease stepper dialog with stress content light lng=en-XA (2.2s)
  ok 2030 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › create lease stepper dialog with stress content light lng=en-XA (2.1s)
  ok 2031 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › create lease stepper dialog with stress content dark lng=en (2.1s)
  ok 2032 [desktop] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › create lease stepper dialog with stress content dark lng=en (2.1s)
  ok 2033 [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › create lease stepper dialog with stress content dark lng=en-XA (2.1s)
Layout violations in "landlord maintenance detail drawer on mobile" (320px, light, en): [
    "rule": "outside-viewport",
    "selector": "p.eyebrow",
    "detail": "right=592 vw=320"
  },
    "selector": "h2#drawer-request-title.t-section.text-fg.break-words",
    "selector": "div.row.flex-wrap",
    "rule": "clipped-text",
    "selector": "label.sr-only",
    "detail": "Comment"
  x  2075 [mobile] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › landlord maintenance detail drawer on mobile light lng=en (2.1s)
  x  2076 [desktop] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › landlord maintenance detail drawer on mobile light lng=en (2.1s)
Layout violations in "landlord maintenance detail drawer on mobile" (320px, light, en-XA): [
    "selector": "span.age",
    "detail": "right=364 vw=320"
Layout violations in "landlord maintenance detail drawer on mobile" (320px, dark, en): [
  x  2079 [mobile] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › landlord maintenance detail drawer on mobile dark lng=en (2.2s)
  x  2080 [desktop] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › landlord maintenance detail drawer on mobile dark lng=en (2.2s)
Layout violations in "landlord maintenance detail drawer on mobile" (320px, dark, en-XA): [
Layout violations in "tenant new request focused flow" (320px, light, en-XA): [
    "rule": "label-not-centred",
    "selector": "button.",
    "detail": "dx=4.6 dy=0.5"
    "detail": "dx=3.5 dy=0.5"
  x  2101 [mobile] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › tenant new request focused flow light lng=en-XA (2.1s)
  x  2102 [desktop] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › tenant new request focused flow light lng=en-XA (2.1s)
  ok 2103 [mobile] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › tenant new request focused flow dark lng=en (1.8s)
  ok 2104 [desktop] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › tenant new request focused flow dark lng=en (2.2s)
Layout violations in "tenant new request focused flow" (320px, dark, en-XA): [
  x  2105 [mobile] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › tenant new request focused flow dark lng=en-XA (2.2s)
  x  2106 [desktop] › tests\e2e\layout.spec.ts:840:9 › V12 Maintenance pages layout (stress states) › tenant new request focused flow dark lng=en-XA (2.1s)
Layout violations in "tenant request detail resolved state" (320px, light, en): [
    "rule": "page-horizontal-scroll",
    "selector": "html",
    "detail": "626 > 320"
    "detail": "right=626 vw=320"
    "selector": "h1#req-detail-title.t-title.text-fg.break-words",
    "selector": "div.flex.flex-wrap.items-center",
Layout violations in "tenant request detail resolved state" (320px, light, en-XA): [
Layout violations in "tenant request detail resolved state" (320px, dark, en): [
Layout violations in "tenant request detail resolved state" (320px, dark, en-XA): [

## states.spec check 9
  x   110 [mobile] › tests\e2e\states.spec.ts:417:3 › UI States Specs › check 9: tenant maintenance new request & filter keepPreviousData under slow API (2.0s)
  x   112 [desktop] › tests\e2e\states.spec.ts:417:3 › UI States Specs › check 9: tenant maintenance new request & filter keepPreviousData under slow API (2.4s)
--
    Error Context: test-results\layout-V12-Maintenance-pag-90af7-solved-state-dark-lng-en-XA-desktop\error-context.md

  13) [desktop] › tests\e2e\states.spec.ts:417:3 › UI States Specs › check 9: tenant maintenance new request & filter keepPreviousData under slow API 

    Error: expect(locator).toBeVisible() failed

    Locator: locator('main [data-skeleton]').first()
    Expected: visible
    Timeout: 300ms
    Error: element(s) not found

    Call log:
      - Expect "toBeVisible" locator('main [data-skeleton]').first() with timeout 300ms
      - waiting for locator('main [data-skeleton]').first()


      433 |     await expect(page).toHaveURL(/\/t\/requests\/new$/, { timeout: 300 });
      434 |     await expect(page.locator('h1')).toHaveText(/New request/i, { timeout: 300 });
    > 435 |     await expect(page.locator('main [data-skeleton]').first()).toBeVisible({ timeout: 300 });
          |                                                                ^
      436 |     await expect(page.getByText(/No active lease found/i)).toBeVisible({ timeout: 4000 });
      437 |     const cls = await getClsScore(page);
      438 |     expect(cls).toBeLessThan(0.05);
        at D:\Projects\bm-wt\V12\tests\e2e\states.spec.ts:435:64

    Error Context: test-results\states-UI-States-Specs-che-291af-PreviousData-under-slow-API-desktop\error-context.md

  14) [mobile] › tests\e2e\layout.spec.ts:415:9 › V7 Lease & tenant pages layout (stress states) › tenant portal active lease with stress content light lng=en-XA 

    Error: tenant portal active lease with stress content at 320px

    expect(received).toEqual(expected) // deep equality

--
    Error Context: test-results\layout-V12-Maintenance-pag-90af7-solved-state-dark-lng-en-XA-mobile\error-context.md

  26) [mobile] › tests\e2e\states.spec.ts:417:3 › UI States Specs › check 9: tenant maintenance new request & filter keepPreviousData under slow API 

    Error: expect(locator).toHaveText(expected) failed

    Locator: locator('h1')
    Expected pattern: /New request/i
    Timeout: 300ms
    Error: element(s) not found

    Call log:
      - Expect "toHaveText" locator('h1') with timeout 300ms
      - waiting for locator('h1')
        - locator resolved to <h1 class="t-title text-fg">Maintenance Requests</h1>
        - unexpected value "Maintenance Requests"


      432 |     await page.locator('a[href="/t/requests/new"]').filter({ visible: true }).first().click();
      433 |     await expect(page).toHaveURL(/\/t\/requests\/new$/, { timeout: 300 });
    > 434 |     await expect(page.locator('h1')).toHaveText(/New request/i, { timeout: 300 });
          |                                      ^
      435 |     await expect(page.locator('main [data-skeleton]').first()).toBeVisible({ timeout: 300 });
