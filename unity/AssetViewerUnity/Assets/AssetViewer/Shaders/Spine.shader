Shader "AssetViewer/Spine" {
 Properties { _MainTex("Texture",2D)="white"{} _SrcBlend("Source Blend",Float)=5 _DstBlend("Destination Blend",Float)=10 _PMA("Premultiplied",Float)=0 }
 SubShader { Tags {"Queue"="Transparent" "RenderType"="Transparent" "IgnoreProjector"="True"} Cull Off ZWrite Off Lighting Off
  Blend [_SrcBlend] [_DstBlend], One OneMinusSrcAlpha
  Pass { CGPROGRAM
   #pragma vertex vert
   #pragma fragment frag
   #include "UnityCG.cginc"
   sampler2D _MainTex;float _PMA;
   struct Input { float4 vertex:POSITION;float2 uv:TEXCOORD0;float2 darkRG:TEXCOORD1;float2 darkBA:TEXCOORD2;fixed4 color:COLOR; };
   struct Output { float4 vertex:SV_POSITION;float2 uv:TEXCOORD0;float3 dark:TEXCOORD1;fixed4 color:COLOR; };
   Output vert(Input v){Output o;o.vertex=UnityObjectToClipPos(v.vertex);o.uv=v.uv;o.color=v.color;o.dark=float3(v.darkRG,v.darkBA.x);return o;}
   fixed4 frag(Output i):SV_Target {fixed4 t=tex2D(_MainTex,i.uv);fixed4 c;c.a=t.a*i.color.a;float3 straight=lerp(t.rgb,t.rgb/max(t.a,.00001),_PMA);c.rgb=straight*i.color.rgb+(1-straight)*i.dark;c.rgb*=lerp(1,c.a,_PMA);return c;}
   ENDCG }
 }
}
