plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "io.github.fenixuzb.kinowatch.tv"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        minSdk = 24
        targetSdk = 37
        versionCode = 10
        versionName = "1.5.4"
    }

    // One code base, two apps: Android TV with a remote, phones and tablets with touch.
    flavorDimensions += "device"
    productFlavors {
        create("tv") {
            dimension = "device"
            applicationId = "io.github.fenixuzb.kinowatch.tv"
            buildConfigField("boolean", "PHONE", "false")
            manifestPlaceholders["orientation"] = "sensorLandscape"
        }
        create("phone") {
            dimension = "device"
            applicationId = "io.github.fenixuzb.kinowatch.phone"
            buildConfigField("boolean", "PHONE", "true")
            manifestPlaceholders["orientation"] = "fullUser"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Signed with the local debug key so the APK installs by hand.
            signingConfig = signingConfigs.getByName("debug")
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
        }
        debug {
            isMinifyEnabled = false
            // x86 is for the TV emulator only.
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86") }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        jniLibs {
            // Required so libkinowatch.so is extracted to nativeLibraryDir and
            // executable via ProcessBuilder under Android 10-16 SELinux policy.
            useLegacyPackaging = true
        }
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.20.0")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    // No longer versioned by the BOM; 1.7.8 is the last release Google made.
    implementation("androidx.compose.material:material-icons-extended:1.7.8")

    // Hardware decoding of 4K HDR, HEVC, AV1, AC3 and HLS.
    val media3 = "1.11.2"
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    implementation("androidx.media3:media3-datasource-okhttp:$media3")

    implementation("io.coil-kt.coil3:coil-compose:3.7.0")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.7.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")

    // "Continue watching" on the TV's home screen, and the QR code of the remote
    implementation("androidx.tvprovider:tvprovider:1.1.0")
    implementation("com.google.zxing:core:3.6.0")

    testImplementation("junit:junit:4.13.2")
}
