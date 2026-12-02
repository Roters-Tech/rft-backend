// Maps mobile-app screen (route) names to the app sections shown in the admin
// dashboard. Kept on the server so sections can be regrouped without shipping a
// new app build. Unknown screens fall into "Other".
const SCREEN_SECTIONS: Record<string, string> = {
  HomeScreen: 'Home',
  AnnouncementDetail: 'Home',

  LibraryScreen: 'Library',
  CoursesScreen: 'Library',
  CourseDetail: 'Library',

  PastQuestionsCatalogScreen: 'Past Questions',
  PastQuestionDetail: 'Past Questions',
  PremiumAccess: 'Past Questions',

  PdfViewer: 'Material Viewer',

  RepScreen: 'Reps & Chat',
  AnnouncementComments: 'Reps & Chat',
  ClassRepChat: 'Reps & Chat',

  AlertsScreen: 'Alerts',
  ProfileScreen: 'Profile',
  LecturerProfile: 'Lecturer Profiles',
};

export function sectionForScreen(screen?: string | null): string {
  if (!screen) return 'Other';
  return SCREEN_SECTIONS[screen] ?? 'Other';
}
