"""0.9.1 시험: 수정·삭제 시 답장 인용 갱신, 검색 참여 방 제한."""
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_participants import make_room  # noqa: E402


class ReplyQuoteRefreshTest(unittest.TestCase):
    def test_edit_updates_reply_quote_in_changed_feed(self):
        room, _ = make_room()
        owner, muse = room.participants["owner"], room.participants["muse"]
        first, _ = room.post_message(owner, "인용 원본")
        reply, _ = room.post_message(muse, "답장", reply_to_id=first["id"])
        since = time.time()
        room.edit_message(owner, first["id"], "인용 수정본")
        changed = {m["id"]: m for m in room.changed_messages(since)}
        self.assertIn(reply["id"], changed)
        self.assertEqual(changed[reply["id"]]["reply_to"]["body"], "인용 수정본")
        self.assertFalse(changed[reply["id"]]["reply_to"]["deleted"])

    def test_delete_updates_reply_quote_in_changed_feed(self):
        room, _ = make_room()
        owner, muse = room.participants["owner"], room.participants["muse"]
        first, _ = room.post_message(owner, "지울 원본")
        reply, _ = room.post_message(muse, "답장", reply_to_id=first["id"])
        since = time.time()
        room.delete_message(owner, first["id"])
        changed = {m["id"]: m for m in room.changed_messages(since)}
        self.assertIn(reply["id"], changed)
        self.assertTrue(changed[reply["id"]]["reply_to"]["deleted"])
        self.assertEqual(changed[reply["id"]]["reply_to"]["body"], "")


class SearchMembershipTest(unittest.TestCase):
    def test_search_without_channel_only_joined_rooms(self):
        room, _ = make_room()
        owner, muse = room.participants["owner"], room.participants["muse"]
        room.post_message(owner, "공통검색어 기본방")
        secret = room.create_channel(owner, "비밀방")  # muse는 비참여
        room.post_message(owner, "공통검색어 비밀방", channel_id=secret["id"])
        # channel_id 생략: 비참여 방 내용은 나오지 않는다
        hits = room.search_messages("공통검색어", user=muse)
        self.assertEqual([h["body"] for h in hits], ["공통검색어 기본방"])
        # 짧은 검색어(LIKE 경로)도 동일하게 제한된다
        hits = room.search_messages("공통", user=muse)
        self.assertEqual([h["body"] for h in hits], ["공통검색어 기본방"])
        # 참여 방을 지정하면 그 방만, 비참여 방 지정 시에도 결과 없음
        hits = room.search_messages("공통검색어", channel_id=secret["id"],
                                    user=muse)
        self.assertEqual(hits, [])
        # 초대받으면 그 방도 검색된다
        room.invite_to_channel(owner, secret["id"], muse["id"])
        hits = room.search_messages("공통검색어", user=muse)
        self.assertEqual(sorted(h["body"] for h in hits),
                         ["공통검색어 기본방", "공통검색어 비밀방"])
        # 주인은 전체 검색 가능(기존 동작 유지)
        hits = room.search_messages("공통검색어", user=owner)
        self.assertEqual(len(hits), 2)


if __name__ == "__main__":
    unittest.main()
