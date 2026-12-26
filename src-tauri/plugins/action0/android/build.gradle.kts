import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.action0.plugin"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    // Custom Tabs for sign-in pages.
    implementation("androidx.browser:browser:1.9.0")
    // The periodic background check.
    implementation("androidx.work:work-runtime-ktx:2.10.5")
    // Google sign-in: AuthorizationClient.
    implementation("com.google.android.gms:play-services-auth:21.4.0")
    implementation("com.fasterxml.jackson.core:jackson-databind:2.15.3")
    implementation(project(":tauri-android"))
    // The widgets' logic (org.json is part of Android, but not of the JVM).
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
