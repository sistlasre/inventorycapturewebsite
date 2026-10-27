import { apiService } from './apiService';
jest.mock('axios', () => ({
  create: () => ({
    get: jest.fn(), defaults: { headers: { common: {} } },
    interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } }
  })
}));

afterEach(() => jest.restoreAllMocks());

test('all project parts follow opaque cursors without JSON wrapping', async () => {
  const get = jest.spyOn(apiService.api, 'get').mockImplementation((url, { params } = {}) => {
    if (url.endsWith('/details/v2')) return Promise.resolve({ data: { boxNames: { b: 'Box' }, projectOwnerId: 'owner' } });
    if (!params?.lastEvaluatedKey) return Promise.resolve({ data: { parts: [{ partId: '1', boxId: 'b' }], lastEvaluatedKey: 'opaque-cursor' } });
    expect(params.lastEvaluatedKey).toBe('opaque-cursor');
    return Promise.resolve({ data: { parts: [{ partId: '2', boxId: 'b' }], lastEvaluatedKey: null } });
  });
  const result = await apiService.getAllPartsForProject('p');
  expect(result.data.parts).toHaveLength(2);
  expect(get).toHaveBeenCalledTimes(3);
});

test('image pagination handles empty pages and preserves cursor', async () => {
  jest.spyOn(apiService.api, 'get').mockImplementation((url, { params }) => {
    if (!params.lastEvaluatedKey) return Promise.resolve({ data: { images: [], lastEvaluatedKey: 'images-cursor' } });
    expect(params.lastEvaluatedKey).toBe('images-cursor');
    return Promise.resolve({ data: { images: [{ partId: 'r', url: 'https://example.com/a.jpg' }], lastEvaluatedKey: null } });
  });
  expect(await apiService.getProjectAuditImages('p')).toHaveLength(1);
});

test('audit joins and orders images without making other callers fetch them', async () => {
  jest.spyOn(apiService.api, 'get').mockImplementation((url, { params } = {}) => {
    if (url.endsWith('/details/v2')) return Promise.resolve({ data: { boxNames: { b: 'Box' } } });
    if (params?.view === 'images') return Promise.resolve({ data: { images: [
      { partId: 'r', imageType: 'supplemental', url: 'https://example.com/2.jpg' },
      { partId: 'r', imageType: 'primary', url: 'https://example.com/1.jpg' }
    ] } });
    return Promise.resolve({ data: { parts: [{ partId: 'r', boxId: 'b' }] } });
  });
  const result = await apiService.getAllPartsForProject('p', { includeImages: true });
  expect(result.data.parts[0].images).toEqual(['https://example.com/1.jpg', 'https://example.com/2.jpg']);
});

test('audit fails explicitly against a backend without image support', async () => {
  jest.spyOn(apiService.api, 'get').mockResolvedValue({ data: { parts: [] } });
  await expect(apiService.getProjectAuditImages('p')).rejects.toThrow(/Update the backend/);
});
