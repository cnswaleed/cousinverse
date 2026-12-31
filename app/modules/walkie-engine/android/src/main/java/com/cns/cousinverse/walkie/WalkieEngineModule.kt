package com.cns.cousinverse.walkie

import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WalkieEngineModule : Module() {
  private val _context: Context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  @Volatile private var _askedTab: String? = null

  override fun definition() = ModuleDefinition {
    Name("WalkieEngine")
    Events("onChange")

    OnCreate {
      WalkieEngine.init(_context)
      WalkieEngine.listener = { state -> sendEvent("onChange", state) }
      if (appContext.currentActivity != null) WalkieEngine.setVisible(true)
    }
    OnDestroy { WalkieEngine.listener = null }
    OnNewIntent { intent -> _askedTab = intent.getStringExtra(Notices.EXTRA_TAB) }
    OnActivityEntersForeground { WalkieEngine.setVisible(true) }
    OnActivityEntersBackground { WalkieEngine.setVisible(false) }

    Function("getState") { WalkieEngine.state() }
    Function("configure") { server: String, token: String, deviceId: String ->
      WalkieEngine.configure(server, token, deviceId)
      if (appContext.currentActivity != null) WalkieEngine.setVisible(true)
    }
    Function("clear") { WalkieEngine.clear(); Unit }
    Function("setEnabled") { value: Boolean -> WalkieEngine.setEnabled(value); Unit }
    Function("setLoud") { value: Boolean -> WalkieEngine.setLoud(value); Unit }
    Function("startTalking") { WalkieEngine.startTalking(); Unit }
    Function("stopTalking") { WalkieEngine.stopTalking(); Unit }
    Function("replay") { talkId: Double, name: String -> WalkieEngine.replay(talkId.toLong(), name); Unit }
    Function("stopPlaying") { WalkieEngine.stopPlaying(); Unit }

    /** The screen a tapped notification asked for. Cleared once read. */
    Function("takeTab") {
      val _intent = appContext.currentActivity?.intent
      val _tab = _askedTab ?: _intent?.getStringExtra(Notices.EXTRA_TAB)
      _askedTab = null
      _intent?.removeExtra(Notices.EXTRA_TAB)
      _tab
    }

    Function("phoneSetup") {
      val _power = _context.getSystemService(Context.POWER_SERVICE) as PowerManager
      mapOf(
        "batteryFree" to _power.isIgnoringBatteryOptimizations(_context.packageName),
        "maker" to Build.MANUFACTURER,
        "needsAutostart" to (Build.MANUFACTURER.lowercase() in AUTOSTART_MAKERS)
      )
    }
    Function("openBatterySettings") {
      @SuppressLint("BatteryLife")
      val _ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${_context.packageName}"))
      open(_ask) || open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }
    Function("openAutostartSettings") {
      AUTOSTART_SCREENS.any { (app, screen) -> open(Intent().setComponent(ComponentName(app, screen))) } ||
        open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${_context.packageName}")))
    }
    AsyncFunction("askMicrophone") { true } // Android asks through React Native's PermissionsAndroid.
    AsyncFunction("askNotifications") { true }
  }

  private fun open(intent: Intent): Boolean = try {
    _context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  } catch (_: Exception) {
    false
  }

  private companion object {
    val AUTOSTART_MAKERS = setOf(
      "xiaomi", "redmi", "poco", "oppo", "realme", "oneplus", "vivo", "iqoo", "huawei", "honor", "infinix", "tecno", "itel"
    )
    val AUTOSTART_SCREENS = listOf(
      "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
      "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
      "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
      "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
      "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"
    )
  }
}
