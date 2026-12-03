class AppConfig {
  /// Passed at build/run time via --dart-define=API_BASE_URL=https://api.yourdomain.com/api
  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://10.0.2.2:8000/api',
  );

  static const bool requireHttpsInRelease = bool.fromEnvironment(
    'REQUIRE_HTTPS',
    defaultValue: true,
  );
}
