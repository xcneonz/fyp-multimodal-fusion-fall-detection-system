"""Runs tests/test_detection.py (fall scenarios on a fake clock), tests/test_wellbeing.py (no movement, out of bed at night)."""
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
print("\n=== fall detection ===")
failed = subprocess.run([sys.executable, str(ROOT / "tests" / "test_detection.py")], cwd=ROOT,
                        env={**os.environ, "PYTHONIOENCODING": "utf-8"}).returncode != 0
print("\n=== wellbeing checks ===")
failed += subprocess.run([sys.executable, str(ROOT / "tests" / "test_wellbeing.py")], cwd=ROOT,
                         env={**os.environ, "PYTHONIOENCODING": "utf-8"}).returncode != 0
print("\n=== thermal sensors (32x24 and 80x62) ===")
failed += subprocess.run([sys.executable, str(ROOT / "tests" / "test_thermal_grid.py")], cwd=ROOT,
                         env={**os.environ, "PYTHONIOENCODING": "utf-8"}).returncode != 0
print("\n=== recording trials (action timing) ===")
failed += subprocess.run([sys.executable, str(ROOT / "tests" / "test_recorder.py")], cwd=ROOT,
                         env={**os.environ, "PYTHONIOENCODING": "utf-8"}).returncode != 0
print("\n=== the pages' wording and requests ===")
failed += subprocess.run([sys.executable, str(ROOT / "tests" / "test_text.py")], cwd=ROOT,
                         env={**os.environ, "PYTHONIOENCODING": "utf-8"}).returncode != 0
for mode in ("centre", "home"):
    site = f"_test_{mode}"
    folder = ROOT / "data" / "sites" / site
    shutil.rmtree(folder, ignore_errors=True)
    print(f"\n=== {mode} ===")
    r = subprocess.run([sys.executable, str(ROOT / "tests" / "test_permissions.py"), mode], cwd=ROOT,
                       env={**os.environ, "KINEMERA_SITE": site, "PYTHONIOENCODING": "utf-8"})
    failed += r.returncode != 0
    shutil.rmtree(folder, ignore_errors=True)
for mode in ("home", "centre"):
    site = f"_test_guide_{mode}"
    folder = ROOT / "data" / "sites" / site
    shutil.rmtree(folder, ignore_errors=True)
    print(f"\n=== guided setup and tips: {mode} ===")
    r = subprocess.run([sys.executable, str(ROOT / "tests" / "test_guide.py"), mode], cwd=ROOT,
                       env={**os.environ, "KINEMERA_SITE": site, "PYTHONIOENCODING": "utf-8"})
    failed += r.returncode != 0
    shutil.rmtree(folder, ignore_errors=True)
site = "_test_alerts"
folder = ROOT / "data" / "sites" / site
shutil.rmtree(folder, ignore_errors=True)
print("\n=== phone alerts ===")
failed += subprocess.run([sys.executable, str(ROOT / "tests" / "test_alerts.py")], cwd=ROOT,
                         env={**os.environ, "KINEMERA_SITE": site, "PYTHONIOENCODING": "utf-8"}).returncode != 0
shutil.rmtree(folder, ignore_errors=True)
site = "_test_residents"
folder = ROOT / "data" / "sites" / site
shutil.rmtree(folder, ignore_errors=True)
print("\n=== rooms, residents, severity and the report ===")
failed += subprocess.run([sys.executable, str(ROOT / "tests" / "test_residents.py")], cwd=ROOT,
                         env={**os.environ, "KINEMERA_SITE": site, "PYTHONIOENCODING": "utf-8"}).returncode != 0
shutil.rmtree(folder, ignore_errors=True)
site = "_test_voice"
folder = ROOT / "data" / "sites" / site
shutil.rmtree(folder, ignore_errors=True)
print("\n=== voice check-in ===")
failed += subprocess.run([sys.executable, str(ROOT / "tests" / "test_voice.py")], cwd=ROOT,
                         env={**os.environ, "KINEMERA_SITE": site, "PYTHONIOENCODING": "utf-8"}).returncode != 0
shutil.rmtree(folder, ignore_errors=True)
print("\nAll tests passed." if not failed else f"\n{failed} mode(s) had failures.")
sys.exit(1 if failed else 0)
