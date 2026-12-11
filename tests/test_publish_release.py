import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location("publisher", Path(__file__).resolve().parents[1] / "desktop" / "publish-release.py")
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


class PublisherTests(unittest.TestCase):
    tag = "v2.0.0"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.input = self.root / "input"
        self.output = self.root / "output"
        for folder in ["portable", "setup", "linux", "macos"]:
            (self.input / folder).mkdir(parents=True)
        with zipfile.ZipFile(self.input / "portable" / "leaf-desktop-portable.zip", "w") as archive:
            archive.writestr("leaf-desktop.exe", b"MZLEAF_UPDATE_TAG=" + self.tag.encode() + b";" + b"x" * 2048)
        (self.input / "setup" / "Leaf-windows-x64-setup.exe").write_bytes(b"MZ" + b"s" * 2048)
        for folder, names in {
            "linux": ["Leaf-linux-x64.deb", "Leaf-linux-x64.AppImage"],
            "macos": ["Leaf-macos-universal-app.tar.gz", "Leaf-macos-universal.dmg"],
        }.items():
            for name in names:
                (self.input / folder / name).write_bytes(name.encode() + b"x" * 2048)
            (self.input / folder / f"SHA256SUMS.{folder}.txt").write_text(
                "".join(f"{publisher.digest(self.input / folder / name)}  {name}\n" for name in names))

    def test_complete_inventory_and_real_checksums(self):
        files, expected = publisher.prepare_assets(self.input, self.output, self.tag)
        self.assertEqual(len(files), 7)
        self.assertEqual(len((self.output / "SHA256SUMS.txt").read_text().splitlines()), 6)
        for path in files:
            publisher.verify_asset({"name": path.name, "state": "uploaded", "digest": "sha256:" + publisher.digest(path), "size": path.stat().st_size}, expected)
        with self.assertRaisesRegex(ValueError, "Remote asset digest"):
            publisher.verify_asset({"name": files[0].name, "state": "uploaded", "digest": "sha256:wrong", "size": files[0].stat().st_size}, expected)

    def test_rejects_tampered_package(self):
        (self.input / "linux" / "Leaf-linux-x64.deb").write_bytes(b"tampered" * 512)
        with self.assertRaisesRegex(ValueError, "Producer SHA-256 mismatch"):
            publisher.prepare_assets(self.input, self.output, self.tag)

    def test_rejects_wrong_updater_tag(self):
        with self.assertRaisesRegex(ValueError, "Native updater tag"):
            publisher.prepare_assets(self.input, self.output, "v9.9.9")

    def test_legacy_or_prefix_tag_is_not_exact_marker(self):
        for wrong in (self.tag + "-lgg.1", self.tag + "0"):
            with zipfile.ZipFile(self.input / "portable" / "leaf-desktop-portable.zip", "w") as archive:
                archive.writestr("leaf-desktop.exe", b"MZLEAF_UPDATE_TAG=" + wrong.encode() + b";" + b"x" * 2048)
            with self.assertRaisesRegex(ValueError, "Native updater tag"):
                publisher.prepare_assets(self.input, self.output, self.tag)

    def test_existing_tag_must_match_before_publication(self):
        target = f"refs/tags/{self.tag}"
        def get(_):
            return [{"ref": target, "object": {"type": "commit", "sha": "wrong"}}]
        with self.assertRaisesRegex(ValueError, "not pinned"):
            publisher.ensure_exact_tag("lgg/leaf", self.tag, "correct", get, lambda *_: self.fail("must not mutate existing tag"))

    def test_create_missing_tag_on_tested_commit(self):
        target = f"refs/tags/{self.tag}"
        calls = []
        def create(*args):
            calls.append(args)
            return json.dumps({"ref": target, "object": {"type": "commit", "sha": "correct"}})
        publisher.ensure_exact_tag("lgg/leaf", self.tag, "correct", lambda _: [], create)
        self.assertEqual(len(calls), 1)
        self.assertIn("sha=correct", calls[0])

    def test_release_visibility_wait_is_bounded_and_retries_only_absence(self):
        draft = {"draft": True, "target_commitish": "exact", "prerelease": False}
        sequence = iter([None, None, draft])
        delays = []
        result = publisher.wait_for_release(lambda: next(sequence),
            ready=lambda item: publisher.require_exact_draft(item, "exact"), sleep=delays.append)
        self.assertEqual(result, draft)
        self.assertEqual(delays, [1, 2])
        delays.clear()
        self.assertIsNone(publisher.wait_for_release(lambda: None,
            ready=lambda _: self.fail("no release"), sleep=delays.append, attempts=3))
        self.assertEqual(delays, [1, 2])

    def test_release_visibility_wait_fails_immediately_on_wrong_revision(self):
        delays = []
        with self.assertRaisesRegex(ValueError, "exact-SHA"):
            publisher.wait_for_release(lambda: {"draft": True, "target_commitish": "wrong", "prerelease": False},
                ready=lambda item: publisher.require_exact_draft(item, "exact"), sleep=delays.append)
        self.assertEqual(delays, [])

    def test_stable_release_policy(self):
        draft = {"draft": True, "target_commitish": "exact", "prerelease": False}
        self.assertTrue(publisher.require_exact_draft(draft, "exact"))
        with self.assertRaisesRegex(ValueError, "stable draft"):
            publisher.require_exact_draft(dict(draft, prerelease=True), "exact")
        calls = []
        publisher.publish_stable(self.tag, lambda *args: calls.append(args))
        self.assertEqual(calls, [("release", "edit", self.tag, "--draft=false", "--prerelease=false", "--latest")])
        self.assertFalse(publisher.require_stable_publication(draft, "exact"))
        self.assertTrue(publisher.require_stable_publication(dict(draft, draft=False), "exact"))
        with self.assertRaisesRegex(ValueError, "metadata mismatch"):
            publisher.require_stable_publication(dict(draft, draft=False, prerelease=True), "exact")

    def test_release_visibility_wait_can_observe_partial_inventory(self):
        stages = iter([{"assets": ["one"]}, {"assets": ["one", "two"]}])
        delays = []
        result = publisher.wait_for_release(lambda: next(stages),
            ready=lambda item: len(item["assets"]) == 2, sleep=delays.append)
        self.assertEqual(result["assets"], ["one", "two"])
        self.assertEqual(delays, [1])


if __name__ == "__main__":
    unittest.main()
