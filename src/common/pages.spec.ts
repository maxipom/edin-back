import { shownPage } from './pages.js';

describe('shownPage', () => {
  it.each([
    [undefined, 45, 1],
    [2, 45, 2],
    [3, 45, 3],
    [9, 45, 3], // one that no longer exists: the last
    [2, 20, 1],
    [5, 0, 1],
  ])('asking for %s of %i rows shows page %i', (asked, total, page) => {
    expect(shownPage(asked, 20, total)).toBe(page);
  });
});
