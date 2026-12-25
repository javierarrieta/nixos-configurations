# jevos-v5 -- Jev CPU classifier for llm01.
# Preserve the official layout so the binary's $ORIGIN runpath finds the
# bundled libraries: $out/jev, $out/lib*, and $out/model/*.
{
  lib,
  stdenvNoCC,
  fetchurl,
  unzip,
}:
let
  version = "5";
  release = "jevos-v5";
  releaseUrl = "https://github.com/feder-cr/jev/releases/download/${release}";

  binarySource = fetchurl {
    url = "${releaseUrl}/jev-linux-x64.tar.gz";
    hash = "sha256-HOd1ZkBVFO0vINZPgiLPnrqbcU0zLwX2KW4MrYTdewQ=";
  };

  modelSource = fetchurl {
    url = "${releaseUrl}/jevos-v5-openvino-int8.zip";
    hash = "sha256-ChFZwxucKrxISvnIZs3P5Sef31krNoY2YlxaeV+XCsw=";
  };
in
stdenvNoCC.mkDerivation {
  pname = "jev";
  inherit version;

  dontUnpack = true;
  dontConfigure = true;
  dontBuild = true;
  dontFixup = true;
  nativeBuildInputs = [ unzip ];

  installPhase = ''
    runHook preInstall

    mkdir -p "$out"
    tar -xzf ${binarySource} --strip-components=1 -C "$out"
    unzip -q ${modelSource} -d "$out"

    test -x "$out/jev"
    test -f "$out/model/model.json"
    test -f "$out/model/openvino_model.xml"
    test -f "$out/model/openvino_model.bin"
    test -f "$out/model/tokenizer.gguf"
    test -f "$out/libopenvino.so.2640"
    test -f "$out/libopenvino_intel_cpu_plugin.so"

    runHook postInstall
  '';

  meta = {
    description = "Official jevos-v5 OpenVINO INT8 CPU classifier server";
    homepage = "https://github.com/feder-cr/jev";
    platforms = [ "x86_64-linux" ];
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
