# R8, for a release build that behaves like the debug one.
#
# Most dependencies ship their own consumer rules inside their artifacts
# (Ktor, OkHttp, Room, Compose, Play Billing, Play Core, Poolakey), so what is
# here is only what R8 cannot work out from this app's own code.

# MARK: - kotlinx.serialization
#
# The API models are decoded by NAME from JSON, through serializers the
# compiler plugin generates and the app reaches only through `serializer()`
# companions. Dropping or renaming those turns a response into a crash, or
# worse, into a model of defaults.
-keepattributes *Annotation*, InnerClasses, Signature, RuntimeVisible*Annotations
-keepclassmembers,allowobfuscation class app.core.model.**, app.core.net.**, app.core.storage.** {
    *** Companion;
    kotlinx.serialization.KSerializer serializer(...);
}
-if @kotlinx.serialization.Serializable class app.core.model.**
-keepclassmembers class app.core.model.<1>$Companion {
    kotlinx.serialization.KSerializer serializer(...);
}
-if @kotlinx.serialization.Serializable class app.core.storage.**
-keepclassmembers class app.core.storage.<1>$Companion {
    kotlinx.serialization.KSerializer serializer(...);
}
-keepclasseswithmembers class app.core.model.**, app.core.net.** {
    public static ** INSTANCE;
}
# The wire enums decode through serializer objects named in their
# @Serializable(with = ...) annotations.
-keep class app.core.model.**$Serializer { *; }

# Navigation 3 keys are saved and restored through their serializers when the
# process is killed in the background (rememberNavBackStack).
-if @kotlinx.serialization.Serializable class app.core.ui.nav.**
-keep class app.core.ui.nav.<1> { *; }
-keepclassmembers class app.core.ui.nav.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# MARK: - Store SDKs
#
# Each store's rules are in its flavor's own file (proguard-bazaar.pro), so
# this file, shared by both builds, names neither SDK. Play Billing and Play
# Core ship their own consumer rules.

# MARK: - Crashes can be read
#
# The lines of a stack trace, against the build's mapping.txt; the files' names
# say nothing.
-keepattributes SourceFile, LineNumberTable
-renamesourcefileattribute SourceFile

# MARK: - The rest
#
# Compile-only annotations and optional loggers R8 sees references to and no
# class for. None of them exist at runtime.
-dontwarn org.slf4j.**
-dontwarn java.lang.management.**

# Calls. LiveKit ships rules for its own classes; the WebRTC layer under it
# and the audio router are called from native code, which R8 cannot see.
-keep class livekit.org.webrtc.** { *; }
-keep class com.twilio.audioswitch.** { *; }
-dontwarn livekit.org.webrtc.**
