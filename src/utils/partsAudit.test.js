import Papa from 'papaparse';
import {
  analyze, blankAudit, capturedRows, confirmationKey, createExpected, datasetSignature, emptyFilters,
  expectedRow, exportAudit, identifiersFrom, isPartIdentifierField, loadDocument, matchRows, parseExpectedCSV, partIdentifiers, primaryIdentifier, quantity, restoreBackup,
  rowMatches, safeImage, savePayload, toggleConfirmed, unmatchGroup, validateAudit
} from './partsAudit';

let counter = 0;
beforeAll(() => {
  Object.defineProperty(window, 'crypto', { configurable: true, value: { randomUUID: () => `test-${++counter}` } });
});

test('problematic CSV rows remain visible for review and survive save/reload and export', () => {
  const document = parseExpectedCSV('MPN,Qty,Location,Notes\nABC,10,Box 1,valid\n,20,Box 1,no identifier\nXYZ,not-a-number,Box 1,bad quantity\n,-5,Box 1,both problems');
  const left = document.lineItems.map(expectedRow);
  const right = [row('r', 10)];
  const groups = analyze(left, right);
  expect(left).toHaveLength(4);
  checkOwnership(groups, left, right);
  expect(groups.find(group => group.left.includes(left[0].id)).status).toBe('exact');
  for (const item of left.slice(1)) expect(groups.find(group => group.left.includes(item.id)).status).toBe('review');
  expect(groups.find(group => group.left.includes(left[1].id)).reason).toContain('No part number identifier');
  expect(groups.find(group => group.left.includes(left[2].id)).reason).toContain('invalid quantity');
  const saved = savePayload(document, groups);
  expect(loadDocument(JSON.stringify(saved), right).lineItems).toHaveLength(4);
  const exported = Papa.parse(exportAudit(left, groups, 'left').replace(/^\uFEFF/, ''), { header: true }).data;
  expect(exported).toHaveLength(4);
  expect(exported[1].MPN).toBe('');
  expect(exported[2].Qty).toBe('not-a-number');
  expect(exported[3].Notes).toBe('both problems');
});

test('files with no recognized identifier column can still be inspected', () => {
  const document = parseExpectedCSV('Unrecognized Column,Qty\n00123,5\n00456,9');
  const left = document.lineItems.map(expectedRow), groups = analyze(left, []);
  expect(document.lineItems.map(item => item.sourceRow['Unrecognized Column'])).toEqual(['00123', '00456']);
  expect(groups.map(group => group.status)).toEqual(['review', 'review']);
  expect(() => parseExpectedCSV('MPN,Qty\n')).toThrow(/no inventory rows/);
  expect(() => parseExpectedCSV('MPN,Qty\n"unterminated,5')).toThrow(/Invalid CSV/);
});

test('CSV supplements keep repeated source-pack quantities', () => {
  const left = [row('l', 1000)], right = [row('r1', 500), row('r2', 500)];
  const csv = exportAudit(left, analyze(left, right), 'left');
  expect(Papa.parse(csv.replace(/^\uFEFF/, ''), { header: true }).data[0]['Captured quantity']).toBe('[500,500]');
});

test('normalized nested fields override stale flattened content without inferring a part number from its label', () => {
  const [captured] = capturedRows([{ partId: 'r', mpn: 'STALE', manualContent: { MPN: 'NEW', Quantity: 0 } }]);
  expect(captured.pn).toBe('NEW');
  expect(captured.quantity).toBe(0);
  expect(capturedRows([{ partId: 'r', name: 'Unknown Part' }])[0].pn).toBe('');
});

test('unmatching and re-creating the same manual group does not resurrect review confirmation', () => {
  const left = [row('l', 10)], right = [row('r', 10)];
  let document = matchRows(documentFor(left), right, ['l'], ['r']);
  const group = analyze(left, right, document.audit)[0];
  document = toggleConfirmed(document, group);
  document = unmatchGroup(document, analyze(left, right, document.audit)[0]);
  document = matchRows(document, right, ['l'], ['r']);
  expect(analyze(left, right, document.audit)[0].confirmed).toBe(false);
});

test('captured content uses manual overrides, preserves zero, and matches final physical locations', () => {
  const [captured] = capturedRows([{
    partId: 'r', boxId: 'b', generatedContent: { mpn: 'generated', quantity: 1 },
    manualContent: { mpn: 'manual', quantity: 0 }, location: 'Proposed new shelf'
  }], { boxNames: { b: 'Box 1' }, locationTree: { b: 'Rack > Box 1' } });
  expect(captured).toMatchObject({ pn: 'manual', quantity: 0, location: 'Box 1', path: 'Rack > Box 1' });
  expect(captured.source.location).toBe('Proposed new shelf');
});
const row = (id, qty, location = 'Box 1', pn = 'ABC', path = 'Rack 1 > Box 1') => ({
  id, pn, secondary: '', quantity: qty, location, path, manufacturer: '', datecode: '', images: [], source: {}
});
const documentFor = left => ({
  lineItems: left.map(item => ({ lineItemId: item.id, partData: {
    mpn: item.pn, quantity: item.quantity, location: item.location
  } })), audit: blankAudit()
});
const checkOwnership = (groups, left, right) => {
  expect(groups.flatMap(group => group.left).sort()).toEqual(left.map(item => item.id).sort());
  expect(groups.flatMap(group => group.right).sort()).toEqual(right.map(item => item.id).sort());
};

const identifierFields = ['Part Number', 'MPN', 'IPN', 'Secondary PN', 'Manufacturer Part Number',
  'Internal Part Number', 'Customer PN', 'Vendor Part No', 'SKU', 'Part Number 2'];
test.each(identifierFields.flatMap(leftField => identifierFields.map(rightField => [leftField, rightField])))(
  'matches expected %s against captured %s, not just the same column',
  (leftField, rightField) => {
    const left = [expectedRow({ lineItemId: 'l', partData: { [leftField]: '00-a/123', quantity: 10, location: 'Box 1' } })];
    const right = capturedRows([{ partId: 'r', boxId: 'b', [rightField]: '00A123', quantity: 10 }],
      { boxNames: { b: 'Box 1' }, locationTree: { b: 'Rack > Box 1' } });
    expect(analyze(left, right).map(group => group.status)).toEqual(['exact']);
    checkOwnership(analyze(left, right), left, right);
  }
);

test('all distinct identifiers survive adapters, CSV save/reload, filtering, and creation', () => {
  const document = parseExpectedCSV('Part Number,MPN,IPN,Secondary PN,Customer PN,QTY,Location\nERP-1,MFG-1,00042,"ALT-1;ALT-2",CUSTOM-1,10,Box 1');
  const left = document.lineItems.map(expectedRow);
  expect(partIdentifiers(left[0])).toEqual(expect.arrayContaining(['ERP-1', 'MFG-1', '00042', 'ALT-1', 'ALT-2', 'CUSTOM-1']));
  const right = capturedRows([{ partId: 'r', boxId: 'b', ipn: '00042', quantity: 10, 'Supplier Part Number': 'SUP-1' }],
    { boxNames: { b: 'Box 1' } });
  const groups = analyze(left, right);
  expect(groups[0].status).toBe('exact');
  expect(rowMatches(left[0], groups[0], { ...emptyFilters(), pn: 'custom1' })).toBe(true);
  const saved = savePayload(document, groups);
  expect(partIdentifiers(loadDocument(JSON.stringify(saved), right).lineItems.map(expectedRow)[0])).toEqual(partIdentifiers(left[0]));
  const created = createExpected({ lineItems: [], audit: blankAudit() }, right, ['r']);
  expect(partIdentifiers(expectedRow(created.lineItems[0]))).toEqual(expect.arrayContaining(['00042', 'SUP-1']));
  expect(primaryIdentifier(right[0])).toBe('00042');
});

test.each(['IPN', 'Secondary PN', 'Customer Part Number'])('imports rows with only %s as a part identifier', field => {
  const document = parseExpectedCSV(`${field},QTY\n00123,0`);
  expect(partIdentifiers(expectedRow(document.lineItems[0]))).toEqual(['00123']);
});

test('identifier lists match individual aliases but do not concatenate into a fabricated identifier', () => {
  const ids = identifiersFrom({ 'Secondary PN': ['A-1; B-2', 'C/3|D 4\nE5,F6'], MPN: 'a1' });
  expect(ids).toEqual(['A-1', 'B-2', 'C/3', 'D 4', 'E5', 'F6']);
  const left = [row('l', 10, 'Box 1', 'B2')];
  expect(analyze(left, [{ ...row('r', 10, 'Box 1', 'OTHER'), secondary: 'A1,B2' }])[0].status).toBe('exact');
  expect(analyze([row('l', 10, 'Box 1', 'A1B2')], [{ ...row('r', 10, 'Box 1', 'OTHER'), secondary: 'A1,B2' }])
    .map(group => group.status)).toEqual(['missingReshoot', 'missingInventory']);
});

test('combined and suspected groups can share an IPN while their primary part numbers differ', () => {
  const left = [{ ...row('l1', 4, 'Box 1', 'ERP-1'), ipn: 'COMMON' }, { ...row('l2', 6, 'Box 1', 'ERP-2'), ipn: 'COMMON' }];
  const right = [{ ...row('r', 10, 'Box 1', 'MFG-3'), secondary: 'COMMON' }];
  expect(analyze(left, right)[0].status).toBe('combined');
  expect(analyze(left.map(item => ({ ...item, location: 'Elsewhere' })), right)[0].status).toBe('suspected');
});

test('quantity and location classify identifier candidates but never create unrelated candidates', () => {
  const left = [{ ...row('l', 10, 'Box 1', 'ERP'), ipn: 'COMMON' }];
  const right = [{ ...row('r', 9, 'Other box', 'MFG'), secondary: 'COMMON' }];
  expect(analyze(left, right)[0].status).toBe('review');
  expect(analyze(left, [row('r', 10, 'Box 1', 'UNRELATED')]).map(group => group.status))
    .toEqual(['missingReshoot', 'missingInventory']);
});

test('transitive identifier chains without a common group identifier remain ambiguous', () => {
  const left = [{ ...row('l1', 4, 'Box 1', 'A'), secondary: 'B' }, { ...row('l2', 6, 'Box 1', 'C'), secondary: 'D' }];
  const right = [{ ...row('r', 10, 'Box 1', 'B'), secondary: 'C' }];
  const groups = analyze(left, right);
  expect(groups[0].status).toBe('review');
  checkOwnership(groups, left, right);
});

test('serials, lots, row IDs, names, quantities and placeholder values are not part identifiers', () => {
  for (const field of ['Serial Number', 'Lot Number', 'partId', 'boxId', 'name', 'IPN Quantity', 'quantity', 'IPN Serial', 'datecode']) {
    expect(isPartIdentifierField(field)).toBe(false);
  }
  expect(identifiersFrom({ MPN: 'N/A', IPN: 'UNKNOWN', PN: '', 'Part Number': '-', aliases: [null, {}, false] })).toEqual([]);
  expect(identifiersFrom({ IPN: 0 })).toEqual(['0']);
  expect(identifiersFrom({ MPN: 'old' }, { mpn: '' })).toEqual([]);
});

test('identifier changes invalidate confirmations and backup fingerprints', () => {
  const left = [{ ...row('l', 10), ipn: 'OLD' }], right = [row('r', 10)];
  const changed = [{ ...left[0], ipn: 'NEW' }];
  expect(confirmationKey(analyze(left, right)[0])).not.toBe(confirmationKey(analyze(changed, right)[0]));
  expect(datasetSignature(left, right)).not.toBe(datasetSignature(changed, right));
});

test('unchanged primary-only matches retain existing confirmation keys and backup fingerprints', () => {
  const left = [row('l', 10)], right = [row('r', 10)], group = analyze(left, right)[0];
  const oldKey = JSON.stringify([group.status, false, ['l'], ['r'],
    [[left[0].id, left[0].pn, '', 10, 'Box 1', 'Rack 1 > Box 1']],
    [[right[0].id, right[0].pn, '', 10, 'Box 1', 'Rack 1 > Box 1']]]);
  expect(confirmationKey(group)).toBe(oldKey);
  const oldSignature = JSON.stringify([left, right].map(rows => rows.map(item =>
    [item.id, item.pn, item.secondary, item.quantity, item.manufacturer, item.datecode, item.location, item.path, item.source])));
  expect(datasetSignature(left, right)).toBe(oldSignature);
});

test.each([
  [[100], [100], 'exact'],
  [[100], [40, 60], 'combined'],
  [[40, 60], [100], 'combined'],
  [[40, 60], [30, 70], 'combined'],
  [[100, 100], [100, 100], 'combined'],
  [[100], [90], 'review'],
  [[0], [0], 'exact'],
  [[''], [0], 'review'],
  [[0.3], [0.1, 0.2], 'combined']
])('matching cardinalities %j / %j', (lq, rq, status) => {
  const left = lq.map((q, i) => row(`l${i}`, q)), right = rq.map((q, i) => row(`r${i}`, q));
  const groups = analyze(left, right);
  expect(groups.map(group => group.status)).toEqual([status]);
  checkOwnership(groups, left, right);
});

test('different locations, missing locations, absent parts, and secondary aliases', () => {
  expect(analyze([row('l', 10, 'Box 2')], [row('r', 10)])[0].status).toBe('suspected');
  expect(analyze([row('l', 10, '')], [row('r', 10)])[0].status).toBe('review');
  expect(analyze([row('l', 10, 'Box 1', 'OTHER')], [row('r', 10)]).map(group => group.status))
    .toEqual(['missingReshoot', 'missingInventory']);
  expect(analyze([row('l', 10)], [{ ...row('r', 10, 'Box 1', 'OTHER'), secondary: 'a-b.c' }])[0].status).toBe('exact');
});

test('repeated location names do not combine across distinct parent paths', () => {
  const left = [row('l', 10)], right = [row('r1', 5), row('r2', 5, 'Box 1', 'ABC', 'Rack 2 > Box 1')];
  expect(analyze(left, right)[0].status).toBe('review');
});

test('parent location can combine child packs within one scope', () => {
  const left = [row('l', 10, 'Rack 1')], right = [row('r1', 5), row('r2', 5, 'Box 2', 'ABC', 'Rack 1 > Box 2')];
  expect(analyze(left, right)[0].status).toBe('combined');
});

test('legacy matches and unknown source fields survive save and reload', () => {
  const right = [row('r', 10)];
  const document = loadDocument(JSON.stringify(JSON.stringify({ extra: 'preserve', lineItems: [{
    lineItemId: 'l', partData: { mpn: '001', quantity: '10', custom: 'value' }, matchedParts: ['r']
  }] })), right);
  expect(document.audit.allocations[0].origin).toBe('legacy');
  const saved = savePayload(document, analyze(document.lineItems.map(expectedRow), right, document.audit));
  expect(saved.lineItems[0].partData.custom).toBe('value');
  expect(saved.extra).toBe('preserve');
  expect(loadDocument(saved, right).audit).toEqual(document.audit);
});

test('manual matching splits automatic groups without duplicate ownership; suppression persists', () => {
  const left = [row('l1', 4), row('l2', 6)], right = [row('r1', 3), row('r2', 7)];
  let document = matchRows(documentFor(left), right, ['l1'], ['r1'], 'Different qty accepted', 'manual', 'm1');
  let groups = analyze(left, right, document.audit);
  expect(groups.find(group => group.id === 'm1').manual).toBe(true);
  checkOwnership(groups, left, right);
  expect(() => matchRows(document, right, ['l1'], ['r2'])).toThrow(/Unmatch/);
  document = unmatchGroup(document, groups.find(group => group.id === 'm1'));
  groups = analyze(left, right, JSON.parse(JSON.stringify(document.audit)));
  expect(groups.find(group => group.left.includes('l1')).right).toEqual([]);
  checkOwnership(groups, left, right);
});

test('N:M manual groups do not serialize duplicate legacy allocations', () => {
  const left = [row('l1', 4), row('l2', 6)], right = [row('r1', 3), row('r2', 7)];
  const document = matchRows(documentFor(left), right, ['l1', 'l2'], ['r1', 'r2']);
  const groups = analyze(left, right, document.audit);
  const payload = savePayload(document, groups);
  expect(payload.lineItems.every(item => !item.matchedParts.length)).toBe(true);
  expect(payload.audit.allocations).toHaveLength(1);
});

test('created expected rows survive unmatch and cannot be created twice', () => {
  const right = [row('r', 0)];
  let document = createExpected(documentFor([]), right, ['r']);
  const left = document.lineItems.map(expectedRow);
  const group = analyze(left, right, document.audit)[0];
  expect(group.created).toBe(true);
  document = unmatchGroup(document, group);
  expect(document.lineItems).toHaveLength(1);
  expect(analyze(left, right, document.audit).every(item => !item.left.length || !item.right.length)).toBe(true);
  expect(() => createExpected(document, right, ['r'])).toThrow(/already/);
});

test.each(['exact', 'combined', 'review', 'missingInventory', 'missingReshoot'])('confirm/unconfirm is independent for %s', status => {
  const left = [row('l', 10)], right = [row('r', 10)];
  const document = documentFor(left);
  const group = { ...analyze(left, right)[0], status };
  const next = toggleConfirmed(document, group);
  expect(next.audit.confirmed).toContain(confirmationKey(group));
  expect(toggleConfirmed(next, group).audit.confirmed).toEqual([]);
  expect(confirmationKey(group)).not.toBe(confirmationKey({ ...group, status: 'changed' }));
  expect(confirmationKey(group)).not.toBe(confirmationKey({ ...group, leftRows: [{ ...left[0], quantity: 11 }] }));
});

test('reordering stable IDs retains decisions, confirmations, and dataset fingerprint', () => {
  const left = [row('l1', 4), row('l2', 6)], right = [row('r1', 3), row('r2', 7)];
  let document = matchRows(documentFor(left), right, ['l1', 'l2'], ['r1', 'r2']);
  document = toggleConfirmed(document, analyze(left, right, document.audit)[0]);
  expect(analyze([...left].reverse(), [...right].reverse(), document.audit)[0].confirmed).toBe(true);
  expect(datasetSignature(left, right)).toBe(datasetSignature([...left].reverse(), [...right].reverse()));
});

test('backup validation rejects wrong datasets, missing IDs, and duplicate ownership', () => {
  const left = [row('l', 1)], right = [row('r', 1)], document = documentFor(left);
  const backup = { version: 1, projectId: 'p', fingerprint: 'f', audit: blankAudit() };
  expect(restoreBackup(backup, 'p', 'f', document, right).audit).toEqual(blankAudit());
  expect(() => restoreBackup(backup, 'p2', 'f', document, right)).toThrow(/different/);
  for (const allocation of [
    { id: 'm', left: ['l'], right: ['missing'], origin: 'manual', note: '' },
    { id: 'm', left: ['l', 'l'], right: ['r'], origin: 'manual', note: '' }
  ]) expect(() => validateAudit({ ...blankAudit(), allocations: [allocation] }, left, right)).toThrow();
  expect(() => loadDocument('{broken', right)).toThrow();
  expect(() => loadDocument({ lineItems: [{ partData: {} }, { lineItemId: 'x', partData: {} }, { lineItemId: 'x', partData: {} }] }, right)).toThrow(/Duplicate/);
});

test('side filters are independent, quantities exact, and location selection exact', () => {
  const sample = row('l', 10, 'Box 1'), group = analyze([sample], [row('r', 10)])[0];
  const leftFilters = { ...emptyFilters(), quantity: '10', location: 'Box 1', statuses: ['exact', 'review'] };
  const rightFilters = emptyFilters();
  expect(rowMatches(sample, group, leftFilters)).toBe(true);
  expect(rowMatches(sample, group, { ...leftFilters, quantity: '1' })).toBe(false);
  expect(rowMatches(sample, group, { ...leftFilters, location: 'Box' })).toBe(false);
  expect(rowMatches(sample, group, { ...leftFilters, quantity: 'nonsense' })).toBe(false);
  expect(rightFilters).toEqual(emptyFilters());
});

test('CSV import preserves leading zeroes, original columns, and zero quantities', () => {
  const document = parseExpectedCSV('Part Number,In Stock,Location,DC,Custom\n00123,0,Box 1,0022,keep');
  expect(document.lineItems[0].partData).toMatchObject({ mpn: '00123', quantity: '0', datecode: '0022' });
  expect(document.lineItems[0].sourceRow.Custom).toBe('keep');
  expect(parseExpectedCSV('Other,Qty\nABC,1').lineItems[0].sourceRow.Other).toBe('ABC');
  expect(parseExpectedCSV('MPN,Qty\nABC,-5').lineItems[0].partData.quantity).toBe('-5');
});

test('safe CSV export labels shared supplements and includes all source rows', () => {
  const left = [{ ...row('l1', 4), source: { MPN: '00123', Note: '=HYPERLINK("bad")' } }, row('l2', 6)];
  const right = [row('r1', 3), row('r2', 7)];
  const csv = exportAudit(left, analyze(left, right), 'left');
  const parsed = Papa.parse(csv.replace(/^\uFEFF/, ''), { header: true }).data;
  expect(parsed).toHaveLength(2);
  expect(parsed[0].MPN).toBe('00123');
  expect(parsed[0].Note.startsWith("'=")).toBe(true);
  expect(parsed[0]['Audit Supplement Scope']).toMatch(/SHARED/);
  expect(parsed[0]['Audit Review']).toBe('Unconfirmed');
});

test('number and URL validation', () => {
  expect(quantity('1,000.25')).toBe(1000.25);
  expect(quantity('')).toBeNull();
  expect(quantity('-1')).toBeNull();
  expect(quantity('1e5')).toBeNull();
  expect(safeImage('javascript:alert(1)')).toBe('');
  expect(safeImage('https://example.com/a.jpg')).toBe('https://example.com/a.jpg');
  expect(capturedRows([{ partId: 'r', quantity: 0 }])[0].quantity).toBe(0);
});
