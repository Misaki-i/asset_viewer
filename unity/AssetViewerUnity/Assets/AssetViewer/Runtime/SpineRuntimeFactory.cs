using System;
namespace AssetViewer.UnityApp {
    public static class SpineRuntimeFactory {
        public static IModelRuntime Load(string entry,string atlas,string version,string packageRoot=null){
            string minor=version.StartsWith("3.8")?"38":version.StartsWith("4.0")?"40":version.StartsWith("4.1")?"41":version.StartsWith("4.2")?"42":null;
            if(minor==null)throw new NotSupportedException("Spine 版本不受支持："+version);
            var type=typeof(SpineRuntimeFactory).Assembly.GetType("AssetViewer.UnityApp.Spine"+minor+"Runtime");
            if(type==null)throw new InvalidOperationException("Spine "+version+" 运行时尚未安装，请运行 unity/tools/install-runtimes.js。");
            return (IModelRuntime)type.GetMethod("Load").Invoke(null,new object[]{entry,atlas,packageRoot});
        }
    }
}
