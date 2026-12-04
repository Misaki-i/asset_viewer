using Newtonsoft.Json.Linq;
using UnityEngine;
namespace AssetViewer.UnityApp {
    public static class UiText {
        static JObject table;
        public static string Language {get=>PlayerPrefs.GetString("language","zh");set{PlayerPrefs.SetString("language",value);PlayerPrefs.Save();}}
        public static string Translate(string text){if(Language=="zh"||string.IsNullOrEmpty(text))return text;if(table==null){var asset=Resources.Load<TextAsset>("UI/Strings");table=asset==null?new JObject():JObject.Parse(asset.text);}return (string)table[Language]?[text]??text;}
    }
}
