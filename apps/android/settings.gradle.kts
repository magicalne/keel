pluginManagement {
  repositories {
    if (System.getenv("KEEL_MAVEN_MIRROR") == "aliyun") {
      maven("https://maven.aliyun.com/repository/google")
      maven("https://maven.aliyun.com/repository/central")
      maven("https://maven.aliyun.com/repository/gradle-plugin")
    }
    google()
    mavenCentral()
    gradlePluginPortal()
  }
}
dependencyResolutionManagement {
  repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
  repositories {
    if (System.getenv("KEEL_MAVEN_MIRROR") == "aliyun") {
      maven("https://maven.aliyun.com/repository/google")
      maven("https://maven.aliyun.com/repository/central")
    }
    google()
    mavenCentral()
  }
}
rootProject.name = "keel-android"
include(":app")
