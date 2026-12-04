using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.UIElements;

namespace AssetViewer.UnityApp.Editor {
    public static class ProjectSetup {
        public static void Configure(){
            if(Application.unityVersion!="2022.3.62f3")throw new InvalidOperationException("此工程要求 Unity 2022.3.62f3，当前："+Application.unityVersion);
            foreach(var plugin in PluginImporter.GetAllImporters().Where(p=>p.assetPath.StartsWith("Assets/Live2D/Cubism/Plugins/"))){
                bool windows=plugin.assetPath.Contains("/Windows/x86_64/");bool android=plugin.assetPath.Contains("/Android/arm64-v8a/");
                plugin.SetCompatibleWithAnyPlatform(false);plugin.SetCompatibleWithEditor(windows);plugin.SetCompatibleWithPlatform(BuildTarget.StandaloneWindows64,windows);plugin.SetCompatibleWithPlatform(BuildTarget.Android,android);
                if(windows){plugin.SetEditorData("OS","Windows");plugin.SetEditorData("CPU","x86_64");plugin.SetPlatformData(BuildTarget.StandaloneWindows64,"CPU","x86_64");}
                if(android)plugin.SetPlatformData(BuildTarget.Android,"CPU","ARM64");plugin.SaveAndReimport();
            }
            PlayerSettings.companyName="PDMStudio";PlayerSettings.productName="AssetViewer Unity";PlayerSettings.bundleVersion="1.0.0";
            PlayerSettings.SetApplicationIdentifier(BuildTargetGroup.Android,"com.assetviewer.unity");PlayerSettings.Android.bundleVersionCode=1;PlayerSettings.Android.minSdkVersion=AndroidSdkVersions.AndroidApiLevel26;PlayerSettings.Android.targetSdkVersion=(AndroidSdkVersions)36;
            PlayerSettings.SetScriptingBackend(BuildTargetGroup.Android,ScriptingImplementation.IL2CPP);PlayerSettings.Android.targetArchitectures=AndroidArchitecture.ARM64;
            PlayerSettings.defaultInterfaceOrientation=UIOrientation.AutoRotation;PlayerSettings.allowedAutorotateToPortrait=true;PlayerSettings.allowedAutorotateToPortraitUpsideDown=false;PlayerSettings.allowedAutorotateToLandscapeLeft=true;PlayerSettings.allowedAutorotateToLandscapeRight=true;PlayerSettings.Android.startInFullscreen=false;
            PlayerSettings.colorSpace=ColorSpace.Gamma;PlayerSettings.runInBackground=true;PlayerSettings.Android.forceInternetPermission=true;
            PlayerSettings.SetApiCompatibilityLevel(BuildTargetGroup.Android,ApiCompatibilityLevel.NET_Standard_2_0);
            PlayerSettings.SetManagedStrippingLevel(BuildTargetGroup.Android,ManagedStrippingLevel.Low);
            var graphics=new SerializedObject(AssetDatabase.LoadAllAssetsAtPath("ProjectSettings/GraphicsSettings.asset")[0]);var included=graphics.FindProperty("m_AlwaysIncludedShaders");
            for(int i=included.arraySize-1;i>=0;i--)if(included.GetArrayElementAtIndex(i).objectReferenceValue is Shader prior&&prior.name=="Hidden/Internal-Colored")included.DeleteArrayElementAtIndex(i);
            foreach(string name in new[]{"AssetViewer/Spine","AssetViewer/DebugLines"}){var shader=Shader.Find(name);if(shader==null)throw new Exception("缺少运行时 Shader："+name);bool found=false;for(int i=0;i<included.arraySize;i++)if(included.GetArrayElementAtIndex(i).objectReferenceValue==shader)found=true;if(!found){included.InsertArrayElementAtIndex(included.arraySize);included.GetArrayElementAtIndex(included.arraySize-1).objectReferenceValue=shader;}}
            graphics.ApplyModifiedPropertiesWithoutUndo();graphics.Dispose();
            PlayerSettings.SetUseDefaultGraphicsAPIs(BuildTarget.Android,false);PlayerSettings.SetGraphicsAPIs(BuildTarget.Android,new[]{UnityEngine.Rendering.GraphicsDeviceType.OpenGLES3});
            var settings=AssetDatabase.LoadAssetAtPath<PanelSettings>("Assets/AssetViewer/Resources/UI/PanelSettings.asset");if(settings==null){settings=ScriptableObject.CreateInstance<PanelSettings>();AssetDatabase.CreateAsset(settings,"Assets/AssetViewer/Resources/UI/PanelSettings.asset");}
            settings.scaleMode=PanelScaleMode.ScaleWithScreenSize;settings.referenceResolution=new Vector2Int(390,844);settings.screenMatchMode=PanelScreenMatchMode.MatchWidthOrHeight;settings.match=0;settings.themeStyleSheet=AssetDatabase.LoadAssetAtPath<ThemeStyleSheet>("Assets/AssetViewer/Resources/UI/Theme.tss");EditorUtility.SetDirty(settings);
            Directory.CreateDirectory("Assets/AssetViewer/Scenes");var scene=EditorSceneManager.NewScene(NewSceneSetup.EmptyScene,NewSceneMode.Single);new GameObject("AssetViewer").AddComponent<AssetViewerApp>();EditorSceneManager.SaveScene(scene,"Assets/AssetViewer/Scenes/AssetViewer.unity");EditorBuildSettings.scenes=new[]{new EditorBuildSettingsScene("Assets/AssetViewer/Scenes/AssetViewer.unity",true)};
            AssetDatabase.SaveAssets();Debug.Log("ASSETVIEWER_CONFIGURED Unity "+Application.unityVersion);
        }
        public static void BuildAndroid(){
            Configure();if(!EditorUserBuildSettings.SwitchActiveBuildTarget(BuildTargetGroup.Android,BuildTarget.Android))throw new Exception("Android 平台切换失败");
            EditorUserBuildSettings.buildAppBundle=false;string output=Path.GetFullPath("Builds/AssetViewer-Unity-android.apk");Directory.CreateDirectory(Path.GetDirectoryName(output));
            var report=BuildPipeline.BuildPlayer(new BuildPlayerOptions{scenes=EditorBuildSettings.scenes.Select(x=>x.path).ToArray(),locationPathName=output,target=BuildTarget.Android,options=BuildOptions.None});
            if(report.summary.result!=BuildResult.Succeeded)throw new Exception("Android 构建失败："+report.summary.result);
            Debug.Log("ASSETVIEWER_APK "+output+" "+report.summary.totalSize+" bytes");
        }
        public static void BuildDesktop(){Configure();Directory.CreateDirectory("Builds/Windows");var report=BuildPipeline.BuildPlayer(new BuildPlayerOptions{scenes=EditorBuildSettings.scenes.Select(x=>x.path).ToArray(),locationPathName="Builds/Windows/AssetViewerUnity.exe",target=BuildTarget.StandaloneWindows64,options=BuildOptions.Development});if(report.summary.result!=BuildResult.Succeeded)throw new Exception("Desktop validation build failed");}
        [MenuItem("AssetViewer/Configure Project")]public static void ConfigureMenu()=>Configure();
        [MenuItem("AssetViewer/Build Android APK")]public static void BuildMenu()=>BuildAndroid();
    }
}
