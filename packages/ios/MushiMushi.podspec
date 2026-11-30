Pod::Spec.new do |s|
  s.name             = 'MushiMushi'
  s.version          = '0.4.0'
  s.summary          = 'The bug button for apps built with AI. Native iOS SDK for Mushi Mushi.'
  s.description      = <<-DESC
    The bug button for apps built with AI. A user taps it; you get the
    cause in plain English and a fix prompt in your editor. This pod provides the native iOS
    SDK: shake-to-report, screenshot capture, offline queue, device
    context, native bottom-sheet widget, breadcrumb ring buffer, rage-tap /
    slow-screen proactive detection, PII scrubbing, and exception
    normalisation.
  DESC

  s.homepage         = 'https://github.com/kensaurus/mushi-mushi'
  s.license          = { :type => 'MIT', :file => 'LICENSE' }
  s.author           = { 'Mushi Mushi' => 'kensaurus@gmail.com' }
  s.source           = {
    :git => 'https://github.com/kensaurus/mushi-mushi.git',
    :tag => "ios-v#{s.version}"
  }
  s.documentation_url = 'https://kensaur.us/mushi-mushi/docs/sdks/ios'

  s.ios.deployment_target  = '15.0'
  s.tvos.deployment_target = '15.0'
  s.swift_versions   = ['5.9']

  s.source_files = 'Sources/MushiMushi/**/*.swift'
  s.frameworks   = 'Foundation', 'UIKit'
end
