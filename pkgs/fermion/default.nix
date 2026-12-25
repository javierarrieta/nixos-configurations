# fermion -- Fermion Research's local inference runtime for Neutrino-2.
# Docs: https://www.fermionresearch.com/docs/
# Package: https://pypi.org/project/fermion-research/
#
# Upstream publishes a `py3-none-any` wheel (~9.4 MiB) but it is not pure
# Python: it bundles the Apple Silicon native runtime (libfermion_n2.dylib,
# metallib, and the decoder) used by Neutrino-2. The Neutrino-2 server path
# imports only numpy, jinja2, tokenizers and huggingface_hub; the wheel's
# torch/transformers/speech Requires-Dist entries belong to the NVIDIA/CPU
# Neutrino-1 and Phonon engines, so they are deliberately not pulled in.
#
# nixpkgs' tokenizers builds Rust from source with a datasets/pyarrow test
# suite, and nixpkgs' huggingface-hub pulls hf-xet (also Rust) plus httpx/typer.
# Every package below is instead installed from its prebuilt PyPI wheel; the
# huggingface-hub version is 0.36.0 because it still uses requests (no
# httpx/typer) and matches tokenizers' `<2.0` constraint. Model weights are not
# in the store: `fermion serve neutrino-2` downloads ~4.84 GB of weights plus
# the 131 MB draft head into ~/.fermion/models (override with $FERMION_HOME) on
# first use.
{
  lib,
  fetchurl,
  python312Packages,
}:

let
  py = python312Packages;

  # The wheel's License-Expression is `Apache-2.0 AND
  # LicenseRef-Fermion-Community-1.1`; the bundled runtime and weights are under
  # the non-free community license, which has commercial-use thresholds.
  fermionCommunityLicense = {
    shortName = "fermion-community-1.1";
    fullName = "Fermion Community License, version 1.1";
    free = false;
    redistributable = false;
    deprecated = false;
    licenseType = "simple";
  };

  hf-xet = py.buildPythonPackage {
    pname = "hf-xet";
    version = "1.4.3";
    format = "wheel";

    src = fetchurl {
      url = "https://files.pythonhosted.org/packages/0b/f8/7aacb8e5f4a7899d39c787b5984e912e6c18b11be136ef13947d7a66d265/hf_xet-1.4.3-cp37-abi3-macosx_11_0_arm64.whl";
      hash = "sha256-4jcXzkGGsmX2mvpm5vAGn+fvvzMVRvXDE9AOEj3IRYM=";
    };

    # Only the PyPI test extra is declared; no runtime dependencies.
    dependencies = [ ];
    doCheck = false;
    dontStrip = true;

    meta = {
      description = "Xet client tech used by huggingface_hub";
      homepage = "https://github.com/huggingface/xet-core";
      license = lib.licenses.asl20;
      platforms = [ "aarch64-darwin" ];
    };
  };

  huggingface-hub = py.buildPythonPackage {
    pname = "huggingface-hub";
    version = "0.36.0";
    format = "wheel";

    src = fetchurl {
      url = "https://files.pythonhosted.org/packages/cb/bd/1a875e0d592d447cbc02805fd3fe0f497714d6a2583f59d14fa9ebad96eb/huggingface_hub-0.36.0-py3-none-any.whl";
      hash = "sha256-e8ya0X1bPwe1fHjnnVJxAtCDE8qieKZBmTrN3LiUVI0=";
    };

    dependencies = with py; [
      filelock
      fsspec
      hf-xet
      packaging
      pyyaml
      requests
      tqdm
      typing-extensions
    ];

    doCheck = false;

    meta = {
      description = "Client library to download and publish models on the Hugging Face Hub";
      homepage = "https://github.com/huggingface/huggingface_hub";
      license = lib.licenses.asl20;
      platforms = [ "aarch64-darwin" ];
    };
  };

  tokenizers = py.buildPythonPackage {
    pname = "tokenizers";
    version = "0.22.2";
    format = "wheel";

    src = fetchurl {
      url = "https://files.pythonhosted.org/packages/2e/47/174dca0502ef88b28f1c9e06b73ce33500eedfac7a7692108aec220464e7/tokenizers-0.22.2-cp39-abi3-macosx_11_0_arm64.whl";
      hash = "sha256-HkGKVUVr7tykYh26tloxiYFGeisYjpgqI+EX8RXOUAE=";
    };

    dependencies = [ huggingface-hub ];
    doCheck = false;
    dontCheckRuntimeDeps = true;
    dontStrip = true;

    meta = {
      description = "Fast tokenizers optimized for research and production";
      homepage = "https://github.com/huggingface/tokenizers";
      license = lib.licenses.asl20;
      platforms = [ "aarch64-darwin" ];
    };
  };
in
py.buildPythonApplication {
  pname = "fermion-research";
  version = "0.3.35";
  format = "wheel";

  src = fetchurl {
    url = "https://files.pythonhosted.org/packages/41/c9/744ba0ddb5eabe4f4b590956940ce85b936d231d234db54fec6c199ce213/fermion_research-0.3.35-py3-none-any.whl";
    hash = "sha256-qlFG58AQcwPjeZyX1mm2AgYWZEDYEg9goier2r0Z3TQ=";
  };

  dependencies = [
    py.numpy
    py.jinja2
    tokenizers
    huggingface-hub
  ];

  # The wheel metadata lists torch, transformers, safetensors, soundfile,
  # scipy and zstandard for the non-Apple-Silicon and speech paths. The
  # Neutrino-2 server path imports only the four dependencies above, so do not
  # make the build check fail on the unused wheel metadata entries.
  dontCheckRuntimeDeps = true;

  # Leave the bundled Mach-O dylibs/metallib byte-identical; Apple Silicon
  # rejects a binary whose code signature no longer matches its contents.
  dontStrip = true;

  meta = {
    description = "Local inference runtime for Fermion Research's Neutrino-2 model";
    homepage = "https://www.fermionresearch.com/";
    changelog = "https://pypi.org/project/fermion-research/0.3.35/";
    # The wrapper is Apache-2.0; the bundled Neutrino-2 runtime and weights are
    # under the non-free Fermion Community License 1.1.
    license = [
      lib.licenses.asl20
      fermionCommunityLicense
    ];
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = [ "aarch64-darwin" ];
    mainProgram = "fermion";
  };
}
