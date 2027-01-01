// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
package com.lbeilc.stronghold.android;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 原生只解析 JS 发来的小型只读快照。它不读图鉴、不计算公式、不补写缺失值；
 * 没有快照/字段为空时，界面显示等待。
 */
final class OverlaySnapshot {
    boolean available;
    boolean hasData;
    long updatedAt;
    Target target;
    final List<Tracked> tracked = new ArrayList<>();
    final List<String> trackedEquipment = new ArrayList<>();
    Economy economy = new Economy();
    Recommendation recommendation = new Recommendation();
    Live live = new Live();
    final List<TargetChoice> targets = new ArrayList<>();

    static final class Target {
        String id;
        String name;
        String stage;
        final List<Member> members = new ArrayList<>();
        final List<Group> groups = new ArrayList<>();
        final List<String> equipment = new ArrayList<>();
        final List<String> goals = new ArrayList<>();
    }

    static final class Member {
        String name;
        boolean key;
    }

    static final class Group {
        int need;
        final List<String> members = new ArrayList<>();
    }

    static final class Tracked {
        String name;
        boolean key;
    }

    static final class Economy {
        Integer round;
        Integer money;
        Integer level;
        Integer upgradeCost;
        Integer next;
        boolean hasData;
    }

    static final class Bond {
        String name;
        int candidates;
        int need;
        boolean canStart;
    }

    static final class Recommendation {
        boolean ready;
        boolean partial;
        int fitCount;
        String topLineup;
        String summary;
        Bond topBond;
    }

    static final class Live {
        boolean available;
        String screenType;
        Boolean shopOpen;
        Integer round;
        Integer money;
        boolean shopRefreshPending;
        boolean shopAdviceEligible;
        boolean stale;
        long updatedAt;
        Integer frameNumber;
        String label;
    }

    static final class TargetChoice {
        String id;
        String name;
    }

    static OverlaySnapshot parse(String raw) {
        OverlaySnapshot out = new OverlaySnapshot();
        if (raw == null || raw.trim().isEmpty()) return out;
        try {
            JSONObject root = new JSONObject(raw);
            out.available = true;
            out.updatedAt = root.optLong("updatedAt", 0L);
            out.hasData = root.optBoolean("hasData", false);

            JSONObject t = root.optJSONObject("target");
            if (t != null) {
                Target target = new Target();
                target.id = string(t, "id");
                target.name = string(t, "name");
                target.stage = string(t, "stage");
                JSONArray members = t.optJSONArray("members");
                if (members != null) {
                    for (int i = 0; i < members.length(); i++) {
                        JSONObject m = members.optJSONObject(i);
                        if (m == null) continue;
                        Member member = new Member();
                        member.name = string(m, "name");
                        member.key = m.optBoolean("key", false);
                        if (member.name != null && !member.name.isEmpty()) target.members.add(member);
                    }
                }
                JSONArray groups = t.optJSONArray("groups");
                if (groups != null) {
                    for (int i = 0; i < groups.length(); i++) {
                        JSONObject g = groups.optJSONObject(i);
                        if (g == null) continue;
                        Group group = new Group();
                        group.need = g.optInt("need", 0);
                        readStrings(g.optJSONArray("members"), group.members);
                        target.groups.add(group);
                    }
                }
                readStrings(t.optJSONArray("equipment"), target.equipment);
                readStrings(t.optJSONArray("goals"), target.goals);
                out.target = target;
            }

            JSONArray tracked = root.optJSONArray("tracked");
            if (tracked != null) {
                for (int i = 0; i < tracked.length(); i++) {
                    JSONObject item = tracked.optJSONObject(i);
                    if (item == null) continue;
                    Tracked x = new Tracked();
                    x.name = string(item, "name");
                    x.key = item.optBoolean("key", false);
                    if (x.name != null && !x.name.isEmpty()) out.tracked.add(x);
                }
            }
            readStrings(root.optJSONArray("trackedEquipment"), out.trackedEquipment);

            JSONObject e = root.optJSONObject("economy");
            if (e != null) {
                Economy economy = new Economy();
                economy.round = integer(e, "round");
                economy.money = integer(e, "money");
                economy.level = integer(e, "level");
                economy.upgradeCost = integer(e, "upgradeCost");
                economy.next = integer(e, "next");
                economy.hasData = e.optBoolean("hasData", false);
                out.economy = economy;
            }

            JSONObject r = root.optJSONObject("recommendation");
            if (r != null) {
                Recommendation rec = new Recommendation();
                rec.ready = r.optBoolean("ready", false);
                rec.partial = r.optBoolean("partial", false);
                rec.fitCount = r.optInt("fitCount", 0);
                rec.topLineup = string(r, "topLineup");
                rec.summary = string(r, "summary");
                JSONObject b = r.optJSONObject("topBond");
                if (b != null) {
                    Bond bond = new Bond();
                    bond.name = string(b, "name");
                    bond.candidates = b.optInt("candidates", 0);
                    bond.need = b.optInt("need", 0);
                    bond.canStart = b.optBoolean("canStart", false);
                    rec.topBond = bond;
                }
                out.recommendation = rec;
            }

            JSONObject live = root.optJSONObject("live");
            if (live != null) {
                Live l = new Live();
                l.available = live.optBoolean("available", false);
                l.screenType = string(live, "screenType");
                l.shopOpen = bool(live, "shopOpen");
                l.round = integer(live, "round");
                l.money = integer(live, "money");
                l.shopRefreshPending = live.optBoolean("shopRefreshPending", false);
                l.shopAdviceEligible = live.optBoolean("shopAdviceEligible", false);
                l.stale = live.optBoolean("stale", false);
                l.updatedAt = live.optLong("updatedAt", 0L);
                l.frameNumber = integer(live, "frameNumber");
                l.label = string(live, "label");
                out.live = l;
            }

            JSONArray targets = root.optJSONArray("targets");
            if (targets != null) {
                for (int i = 0; i < targets.length(); i++) {
                    JSONObject item = targets.optJSONObject(i);
                    if (item == null) continue;
                    TargetChoice choice = new TargetChoice();
                    choice.id = string(item, "id");
                    choice.name = string(item, "name");
                    if (choice.id != null && choice.name != null && !choice.name.isEmpty()) out.targets.add(choice);
                }
            }
            return out;
        } catch (Exception e) {
            // 损坏/截断的快照按“没有数据”处理，不能退回上一次的旧推荐。
            return new OverlaySnapshot();
        }
    }

    private static String string(JSONObject o, String key) {
        if (o == null || !o.has(key) || o.isNull(key)) return null;
        Object v = o.opt(key);
        return v == null ? null : String.valueOf(v);
    }

    private static Integer integer(JSONObject o, String key) {
        if (o == null || !o.has(key) || o.isNull(key)) return null;
        Object v = o.opt(key);
        return v instanceof Number ? ((Number) v).intValue() : null;
    }

    private static Boolean bool(JSONObject o, String key) {
        if (o == null || !o.has(key) || o.isNull(key)) return null;
        Object v = o.opt(key);
        return v instanceof Boolean ? (Boolean) v : null;
    }

    private static void readStrings(JSONArray array, List<String> out) {
        if (array == null) return;
        for (int i = 0; i < array.length(); i++) {
            Object v = array.opt(i);
            if (v instanceof String) {
                String s = (String) v;
                if (!s.isEmpty()) out.add(s);
            }
        }
    }
}
