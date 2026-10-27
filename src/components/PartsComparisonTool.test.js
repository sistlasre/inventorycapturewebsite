import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import PartsComparisonTool from './PartsComparisonTool';
import { apiService } from '../services/apiService';
import { blankAudit } from '../utils/partsAudit';

let mockUser = { user_id: 'owner' };
jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock('react-router-dom', () => ({ useParams: () => ({ projectId: 'p' }) }));
jest.mock('./ProjectHeader', () => props => <h1>{props.project.projectName}</h1>);
jest.mock('../services/apiService', () => ({
  apiService: { api: { get: jest.fn() }, getAllPartsForProject: jest.fn(), updateProject: jest.fn() }
}));

let root, container;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'crypto', { configurable: true, value: { randomUUID: () => 'manual-test-id' } });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  mockUser = { user_id: 'owner' };
  apiService.api.get.mockResolvedValue({ data: {
    projectId: 'p', projectName: 'Audit Project', expectedLineItems: {
      lineItems: [{ lineItemId: 'l', partData: { mpn: '00123', quantity: '10', location: 'Box 1', manufacturer: 'Example MFR' } }], audit: blankAudit()
    }
  } });
  apiService.getAllPartsForProject.mockResolvedValue({ data: {
    projectOwnerId: 'owner', boxNames: { b: 'Box 1' }, locationTree: { b: 'Rack > Box 1' },
    parts: [{ partId: 'r', boxId: 'b', mpn: '00123', quantity: '10', images: ['https://example.com/1.jpg'] }]
  } });
  apiService.updateProject.mockReset().mockResolvedValue({});
});

test('changing one side filter does not reset the opposite page; clear all resets location searches', async () => {
  apiService.getAllPartsForProject.mockResolvedValue({ data: {
    projectOwnerId: 'owner', boxNames: { b: 'Box 1' },
    parts: Array.from({ length: 55 }, (_, index) => ({ partId: `r${index}`, mpn: `PART-${index}`, boxId: 'b', quantity: '1' }))
  } });
  await mount();
  await change(byLabel('Captured / Reshoot Part number / alias'), 'PART');
  await click(byLabel('Next right rows'));
  expect(byLabel('right rows pagination').textContent).toContain('page 2 of 2');
  await change(byLabel('Expected / ERP Manufacturer'), 'Example');
  expect(byLabel('right rows pagination').textContent).toContain('page 2 of 2');
  await change(byLabel('Captured / Reshoot find location'), 'Suggestion search');
  await click(button('Clear all filters'));
  expect(byLabel('Captured / Reshoot find location').value).toBe('');
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  jest.clearAllMocks();
});
const mount = async () => act(async () => { root.render(<PartsComparisonTool />); });
const click = async element => act(async () => { Simulate.click(element); });
const change = async (element, value) => act(async () => { Simulate.change(element, { target: { value } }); });
const button = text => [...document.querySelectorAll('button')].find(node => node.textContent === text);
const byLabel = label => document.querySelector(`[aria-label="${label}"]`);

test('preserves project header, column contracts, image links, and group modal', async () => {
  await mount();
  expect(document.querySelector('h1').textContent).toBe('Audit Project');
  expect([...byLabel('Expected / ERP inventory').querySelectorAll('th')].map(node => node.textContent))
    .toEqual(['Location', 'Date Code', 'Manufacturer', 'Quantity', 'Part Number']);
  expect([...byLabel('Captured / Reshoot inventory').querySelectorAll('th')].map(node => node.textContent))
    .toEqual(['MPN', 'Secondary PN', 'Quantity', 'Manufacturer', 'Date Code', '1', '2', '3', 'Location']);
  expect(byLabel('Image 1 for 00123').href).toBe('https://example.com/1.jpg');
  await click(byLabel('Review left 00123'));
  expect(document.querySelector('[role="dialog"]').textContent).toContain('Unique part number');
});

test('failed save keeps confirmation and unsaved state; retry persists it', async () => {
  await mount();
  await click(byLabel('Review left 00123'));
  apiService.updateProject.mockRejectedValueOnce(new Error('Network unavailable'));
  await click(button('Confirm review'));
  expect(document.body.textContent).toContain('Network unavailable');
  expect(document.body.textContent).toContain('Unsaved changes');
  expect(button('Confirmed · mark unconfirmed')).toBeDefined();
  expect(button('Save audit').disabled).toBe(false);
  await click(button('Save audit'));
  expect(document.body.textContent).toContain('Audit saved to this project.');
  const payload = JSON.parse(apiService.updateProject.mock.calls[1][1].expectedLineItems);
  expect(payload.audit.confirmed).toHaveLength(1);
});

test('read-only users cannot select, save, confirm, or import', async () => {
  mockUser = { user_id: 'viewer' };
  await mount();
  expect(byLabel('Select left 00123').disabled).toBe(true);
  expect(button('Save audit')).toBeUndefined();
  expect(byLabel('Import Expected CSV')).toBeNull();
  await click(byLabel('Review left 00123'));
  expect(button('Confirm review')).toBeUndefined();
  expect(apiService.updateProject).not.toHaveBeenCalled();
});

test('opposite search clears blocking filters and retains source-side search', async () => {
  await mount();
  await change(byLabel('Expected / ERP Manufacturer'), 'Example');
  await change(byLabel('Captured / Reshoot Quantity (exact)'), '999');
  await change(byLabel('Review status'), 'unconfirmed');
  const pn = byLabel('Expected / ERP inventory').querySelector('button.audit-pn');
  await click(pn);
  expect(byLabel('Captured / Reshoot Part number / alias').value).toBe('00123');
  expect(byLabel('Captured / Reshoot Quantity (exact)').value).toBe('');
  expect(byLabel('Expected / ERP Manufacturer').value).toBe('Example');
  expect(byLabel('Review status').value).toBe('');
  expect(document.body.textContent).toContain('Independent view');
});

test('cross-field identifiers produce a match and each modal identifier searches the opposite side', async () => {
  apiService.api.get.mockResolvedValue({ data: {
    projectId: 'p', projectName: 'Audit Project', expectedLineItems: {
      lineItems: [{ lineItemId: 'l', partData: { mpn: 'ERP-A', ipn: 'LINK', quantity: '10', location: 'Box 1' } }], audit: blankAudit()
    }
  } });
  apiService.getAllPartsForProject.mockResolvedValue({ data: {
    projectOwnerId: 'owner', boxNames: { b: 'Box 1' }, locationTree: { b: 'Rack > Box 1' },
    parts: [{ partId: 'r', boxId: 'b', mpn: 'MFG-A', secondarypartnumber: 'ALT-CAP1,ALT-CAP2', ipn: 'LINK', quantity: '10' }]
  } });
  await mount();
  await click(byLabel('Review left ERP-A'));
  expect(document.querySelector('[role="dialog"]').textContent).toContain('Exact Match');
  const alias = [...byLabel('Part identifiers for l').querySelectorAll('button')].find(node => node.textContent === 'LINK');
  await click(alias);
  expect(byLabel('Captured / Reshoot Part number / alias').value).toBe('LINK');
  expect(byLabel('Captured / Reshoot inventory').textContent).toContain('MFG-A');
  const secondary = [...byLabel('Captured / Reshoot inventory').querySelectorAll('button')].find(node => node.textContent === 'ALT-CAP2');
  await click(secondary);
  expect(byLabel('Expected / ERP Part number / alias').value).toBe('ALT-CAP2');
});

test('selection survives filtering, mismatched quantities require confirmation, and manual match saves', async () => {
  apiService.getAllPartsForProject.mockResolvedValue({ data: {
    projectOwnerId: 'owner', boxNames: { b: 'Box 1' }, locationTree: { b: 'Rack > Box 1' },
    parts: [{ partId: 'r', boxId: 'b', mpn: '00123', quantity: '9' }]
  } });
  await mount();
  await act(async () => { Simulate.change(byLabel('Select left 00123')); Simulate.change(byLabel('Select right 00123')); });
  await change(byLabel('Expected / ERP Part number / alias'), 'hidden');
  expect(document.body.textContent).toContain('1 expected / 1 captured selected');
  await click(button('Match selected'));
  expect(document.body.textContent).toContain('Match different quantities?');
  expect(apiService.updateProject).not.toHaveBeenCalled();
  await click(button('Confirm'));
  expect(apiService.updateProject).toHaveBeenCalledTimes(1);
  expect(JSON.parse(apiService.updateProject.mock.calls[0][1].expectedLineItems).audit.allocations[0])
    .toMatchObject({ left: ['l'], right: ['r'], origin: 'manual' });
});
