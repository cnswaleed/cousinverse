Pod::Spec.new do |s|
  s.name           = 'WalkieEngine'
  s.version        = '1.0.0'
  s.summary        = 'Walkie talkie engine for The Cousinverse'
  s.description    = 'Plays and records walkie talks, also while the app is closed.'
  s.author         = 'CNS'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'PushToTalk', 'AVFoundation', 'UserNotifications'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
