import glob, importlib.util, os


def add_graphics_libraries():
    """Make the NVIDIA libraries from setup-graphics-card.cmd findable. Returns whether they are installed."""
    if os.name != "nt":
        return False
    spec = importlib.util.find_spec("nvidia")
    folders = [os.path.join(base, name, "bin") for base in (spec.submodule_search_locations if spec else []) for name in ("cublas", "cudnn")]
    # Some releases keep the files in a folder per CUDA version.
    folders = [os.path.dirname(file) for folder in folders for file in glob.glob(os.path.join(folder, "**", "*64_*.dll"), recursive=True)]
    folders = list(dict.fromkeys(folders))
    names = " ".join(os.path.basename(file) for folder in folders for file in glob.glob(os.path.join(folder, "*.dll")))
    if "cublas64_12" not in names or "cudnn_ops64_9" not in names:
        return False
    os.environ["PATH"] = os.pathsep.join([*folders, os.environ.get("PATH", "")])
    for folder in folders:
        os.add_dll_directory(folder)
    return True
