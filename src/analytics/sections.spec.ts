import { sectionForScreen } from './sections';

describe('sectionForScreen', () => {
  it('maps app screens to sections', () => {
    expect(sectionForScreen('PastQuestionDetail')).toBe('Past Questions');
    expect(sectionForScreen('PdfViewer')).toBe('Material Viewer');
    expect(sectionForScreen('ClassRepChat')).toBe('Reps & Chat');
  });

  it('falls back to Other', () => {
    expect(sectionForScreen('SomethingNew')).toBe('Other');
    expect(sectionForScreen(undefined)).toBe('Other');
  });
});
