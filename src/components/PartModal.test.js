import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import PartModal from './PartModal';
import { apiService } from '../services/apiService';

jest.mock('../services/apiService', () => ({
  apiService: { getPartDetails: jest.fn(), updatePart: jest.fn() }
}));
jest.mock('react-inner-image-zoom', () => () => <div>Image preview</div>);

const part = {
  partId: 'part-1',
  name: 'Part 1',
  status: 'never_reviewed',
  images: [{ id: 'image-1', uri: 'https://example.com/image.jpg', type: 'primary' }]
};
let root, container, onPartChange;
const button = text => [...document.querySelectorAll('button')].find(node => node.textContent === text);
const mount = async (status = 'never_reviewed') => {
  apiService.getPartDetails.mockResolvedValue({ data: { ...part, status } });
  await act(async () => {
    root.render(<PartModal show part={part} onPartChange={onPartChange} />);
  });
};
const click = async element => act(async () => { Simulate.click(element); });

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  onPartChange = jest.fn();
  apiService.updatePart.mockReset().mockResolvedValue({});
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  jest.clearAllMocks();
});

test.each([
  ['Mark as Scrap', 'scrap'],
  ['Request More Photos', 'more_photos_requested']
])('%s updates the API, local status, and parent', async (label, reviewStatus) => {
  await mount();
  await click(button(label));
  expect(apiService.updatePart).toHaveBeenCalledWith(part.partId, { reviewStatus });
  expect(onPartChange).toHaveBeenCalledWith(null, { ...part, status: reviewStatus, reviewStatus });
  expect(button(label)).toBeUndefined();
});

test('review actions and full image share a row, with centered image controls below', async () => {
  await mount();
  const scrap = button('Mark as Scrap');
  const photos = button('Request More Photos');
  expect(scrap.nextElementSibling).toBe(photos);
  const headerRow = scrap.parentElement.parentElement;
  const controlsRow = headerRow.nextElementSibling;
  expect(headerRow.textContent).toContain('Images (1)');
  expect(photos.nextElementSibling.title).toBe('View Full Image');
  expect(headerRow.querySelector('[title="View Full Image"]')).not.toBeNull();
  expect(controlsRow.classList.contains('justify-content-center')).toBe(true);
  expect(controlsRow.querySelector('[title="Rotate Image 90° Clockwise"]')).not.toBeNull();
  expect(controlsRow.querySelector('[title="View Full Image"]')).toBeNull();
  expect(controlsRow.querySelector('input[type="range"]')).not.toBeNull();
});

test('both status actions are disabled while an update is pending', async () => {
  let resolveUpdate;
  apiService.updatePart.mockImplementation(() => new Promise(resolve => { resolveUpdate = resolve; }));
  await mount();
  await click(button('Mark as Scrap'));
  expect(button('Mark as Scrap').disabled).toBe(true);
  expect(button('Updating...').disabled).toBe(true);
  await act(async () => resolveUpdate({}));
});

test('scrap remains available when more photos have already been requested', async () => {
  await mount('more_photos_requested');
  expect(button('Request More Photos')).toBeUndefined();
  await click(button('Mark as Scrap'));
  expect(apiService.updatePart).toHaveBeenCalledWith(part.partId, { reviewStatus: 'scrap' });
});
