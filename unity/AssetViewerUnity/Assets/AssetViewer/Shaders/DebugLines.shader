Shader "AssetViewer/DebugLines" {
 SubShader { Tags {"Queue"="Overlay"} Cull Off ZWrite Off ZTest Always Blend SrcAlpha OneMinusSrcAlpha
  Pass { CGPROGRAM
   #pragma vertex vert
   #pragma fragment frag
   #include "UnityCG.cginc"
   struct V {float4 position:POSITION;fixed4 color:COLOR;};
   struct F {float4 position:SV_POSITION;fixed4 color:COLOR;};
   F vert(V v){F f;f.position=UnityObjectToClipPos(v.position);f.color=v.color;return f;}
   fixed4 frag(F f):SV_Target{return f.color;}
   ENDCG }
 }
}
