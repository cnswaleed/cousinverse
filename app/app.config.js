const fs = require('fs');

// Set ALLOW_HTTP=1 only to test against a server on your own Wi-Fi. Real builds need https.
const _allowHttp = process.env.ALLOW_HTTP === '1';
const _server = process.env.COUSINVERSE_SERVER || 'https://cousins.example.com';
// FREE_APPLE=1 builds without Push to Talk and push, which a free Apple ID may not use.
const _freeApple = process.env.FREE_APPLE === '1';
const _googleFile = './google-services.json';

module.exports = {
  expo: {
    name: 'The Cousinverse',
    slug: 'cousinverse',
    scheme: 'cousinverse',
    version: '1.0.0',
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'light',
    extra: { server: _server },
    ios: {
      bundleIdentifier: 'com.tss.thecousinverse',
      buildNumber: '1',
      supportsTablet: false,
      entitlements: _freeApple
        ? {}
        : { 'com.apple.developer.push-to-talk': true, 'aps-environment': 'development' },
      infoPlist: {
        UIBackgroundModes: _freeApple ? ['audio'] : ['audio', 'push-to-talk', 'remote-notification'],
        WalkieClosedApp: !_freeApple,
        NSMicrophoneUsageDescription: 'The Cousinverse uses the microphone while you hold the talk button.',
        ITSAppUsesNonExemptEncryption: false,
        ...(_allowHttp && { NSAppTransportSecurity: { NSAllowsArbitraryLoads: true } }),
      },
    },
    android: {
      package: 'com.tss.thecousinverse',
      versionCode: 1,
      allowBackup: false,
      blockedPermissions: ['android.permission.SYSTEM_ALERT_WINDOW'],
      adaptiveIcon: { foregroundImage: './assets/icon-foreground.png', backgroundColor: '#005B63' },
      ...(fs.existsSync(`${__dirname}/${_googleFile}`) && { googleServicesFile: _googleFile }),
    },
    // Only for the web version, which the family server offers under /app.
    ...(process.env.WEB_APP === '1' && { experiments: { baseUrl: '/app' } }),
    plugins: [
      'expo-secure-store',
      'expo-font',
      'expo-image',
      'expo-sharing',
      '@react-native-community/datetimepicker',
      ['expo-splash-screen', { image: './assets/splash.png', imageWidth: 180, backgroundColor: '#005B63' }],
      [
        'expo-image-picker',
        {
          photosPermission: 'The Cousinverse opens your photos so you can share one with the family.',
          cameraPermission: false,
          microphonePermission: 'The Cousinverse uses the microphone while you hold the talk button.',
        },
      ],
      [
        'expo-build-properties',
        {
          // targetSdk stays at 36: from 37 on, Android silences audio that a push starts in a closed app.
          android: { minSdkVersion: 26, targetSdkVersion: 36, usesCleartextTraffic: _allowHttp },
          ios: { deploymentTarget: '16.4' },
        },
      ],
    ],
  },
};
