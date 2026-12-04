using System;
using System.IO;
using System.Linq;
using UnityEditor.Android;
using UnityEngine;
namespace AssetViewer.UnityApp.Editor {
    public sealed class AndroidBuildSupport : IPostGenerateGradleAndroidProject {
        public int callbackOrder=>1000;
        public void OnPostGenerateGradleAndroidProject(string path){
            // Unity 2022's bundled AGP can build API 36 with a current AAPT2. Keep the override machine-local in the generated Gradle project.
            string[] roots={Environment.GetEnvironmentVariable("ANDROID_SDK_ROOT"),Environment.GetEnvironmentVariable("ANDROID_HOME"),"D:/Android/Sdk",AndroidExternalToolsSettings.sdkRootPath};
            string executable=null;
            foreach(string root in roots){if(string.IsNullOrEmpty(root)||!Directory.Exists(Path.Combine(root,"build-tools")))continue;foreach(string tools in Directory.GetDirectories(Path.Combine(root,"build-tools")).OrderByDescending(x=>x,StringComparer.Ordinal)){string candidate=Path.Combine(tools,Application.platform==RuntimePlatform.WindowsEditor?"aapt2.exe":"aapt2");if(File.Exists(candidate)){executable=candidate;break;}}if(executable!=null)break;}
            if(executable==null)throw new IOException("找不到 Android build-tools/aapt2");
            string file=Path.Combine(Directory.GetParent(path).FullName,"gradle.properties");string properties=File.Exists(file)?File.ReadAllText(file):"";
            properties=string.Join("\n",properties.Split('\n').Where(line=>!line.StartsWith("android.aapt2FromMavenOverride=")&&!line.StartsWith("android.suppressUnsupportedCompileSdk=")));
            File.WriteAllText(file,properties+"\nandroid.aapt2FromMavenOverride="+executable.Replace('\\','/')+"\nandroid.suppressUnsupportedCompileSdk=36\n");
        }
    }
}
