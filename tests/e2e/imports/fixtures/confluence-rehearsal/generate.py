"""Generate synthetic Atlassian Cloud downloads from the observed export schema."""
import csv
import io
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

FIXTURES = Path(__file__).resolve().parent
ROLE = "Role - Confluence - northwind"
SPACE = "62001"
CREATED = "2025-03-07 01:12:13.000"
UPDATED = "2025-11-02 06:30:00.000"


def user_id(number):
    return f"700001:5cb480ea-05c7-4525-8821-{number:012d}"


def csv_bytes(columns, rows, line_ending="\r\n"):
    result = io.StringIO()
    writer = csv.writer(result, lineterminator=line_ending)
    writer.writerow(columns)
    writer.writerows(rows)
    return result.getvalue().encode()


with ZipFile(FIXTURES.parent / "real" / "confluence-space-export.zip") as reference:
    headers = {
        name: next(csv.reader(io.StringIO(reference.read(name).decode())))
        for name in reference.namelist()
        if name in {
            "spaces.csv.gz", "content.csv.gz", "bodycontent.csv.gz", "user_mapping.csv.gz",
            "content_permissions.csv.gz", "content_label.csv.gz", "label.csv.gz",
            "spacepermissions.csv.gz", "spacerole_assignments.csv.gz",
        }
    }


def table(name, rows):
    columns = headers[name + ".csv.gz"]
    return csv_bytes(columns, ([row.get(column, "") for column in columns] for row in rows))


people = [
    (user_id(1), "Ops Owner", "ops-owner@example.com", "Active", "Admin"),
    (user_id(2), "Amélie Ōta", "amelie@example.com", "Active", "User"),
]
people += [(user_id(i), f"Northwind Teammate {i:02}", f"team{i:02}@example.com", "Active", "User") for i in range(3, 68)]
people += [
    (user_id(68), "Departed Writer", "departed@example.com", "Deactivated", "User"),
    (user_id(69), "Suspended Operator", "suspended@example.com", "Suspended", "User"),
    (user_id(70), "Outside Reviewer", "reviewer@example.com", "Active", "Guest"),
    (user_id(71), "Finance Only", "finance@example.com", "Active", "None"),
    (user_id(72), "Repeated Entry", "repeat@example.com", "Active", "User"),
    (user_id(72), "Repeated Entry", "repeat@example.com", "Active", "User"),
]
(FIXTURES / "users.csv").write_bytes(csv_bytes(
    ["User ID", "User name", "Email", "User status", "Added to org", "Org role",
     "Last seen in Confluence - northwind", ROLE],
    (row[:4] + ("2020-01-15", "None", "", row[4]) for row in people),
    line_ending="\n",
))

content, bodies = [], []


def add(identifier, title, body=None, *, kind="PAGE", status="current", parent="", previous="",
        version=1, comment="", position="", creator=2, modifier=2, attachment_page=""):
    identifier = str(identifier)
    content.append(dict(contentid=identifier, hibernateversion=1, contenttype=kind, title=title,
                        lowertitle=title.lower(), version=version, creator=user_id(creator),
                        creationdate=CREATED, lastmodifier=user_id(modifier), lastmoddate=UPDATED,
                        versioncomment=comment, prevver=previous, content_status=status,
                        spaceid=SPACE, parentid=parent, child_position=position,
                        pageid=attachment_page))
    if body is not None:
        bodies.append(dict(bodycontentid=80000 + len(bodies), body=body, contentid=identifier, bodytypeid=2))


add(71000, "Northwind Operations", "<h1>Northwind Operations</h1><p>Field guide for the Northwind team.</p>")
add(71001, "Café 東京 — launch", '<p>Crème brûlée &amp; 東京 ☕</p><ac:link><ri:page ri:space-key="OPS" ri:content-title="Shift handover"/><ac:plain-text-link-body><![CDATA[Handover]]></ac:plain-text-link-body></ac:link>', parent=71000, version=2, comment="Translate launch notes", position=1, creator=68)
add(71002, "Shift handover", "<p>Night handover · Los Angeles to Kolkata.</p>", parent=71000, position=2)
add(71003, "Incident log", "<p>" + "Café incident log · " * 290 + "FIN DU JOURNAL</p>", parent=71000, position=3)
add(71004, "Runbook", '<p>Operations copy.</p><ac:link><ri:page ri:content-title="Runbook"/></ac:link>', parent=71000, position=4)
add(71005, "Runbook", '<p>Warehouse copy.</p><ac:link><ri:page ri:space-key="OTHER" ri:content-title="External Runbook"/></ac:link><ac:image><ri:attachment ri:filename="old-plan.png"/></ac:image>', parent=71002, position=5)
for i in range(6, 96):
    add(71000 + i, f"Work instruction {i:02}", f"<p>Procedure {i:02}: check inventory prior to dispatch.</p>", parent=71000, position=i, creator=3 + i % 60, modifier=3 + i % 60)
add(71100, "Closed branch manual", "<p>Former branch procedures.</p>", status="archived", parent=71000)
add(71101, "Deleted schedule", "<p>Deleted by the publisher.</p>", status="deleted", parent=71000)
add(71102, "Unpublished handbook", "<p>Draft revision.</p>", status="draft", parent=71000)
add(71103, "Café launch (old)", "<p>Earlier launch notes.</p>", status="historical", previous=71001, comment="Initial draft", modifier=68)
add(71104, "Old runbook", "<p>Historical copy without the current page.</p>", status="historical", previous=79999)
add(71105, "old-plan.png", kind="ATTACHMENT", attachment_page=71005)
add(71106, "", "<p>Review before cutover.</p>", kind="COMMENT", attachment_page=71001)

tables = {
    "spaces": [dict(spaceid=SPACE, spacename="Northwind Operations", spacekey="OPS", lowerspacekey="ops", homepage=71000, creator=user_id(1), creationdate=CREATED, spacetype="global", spacestatus="CURRENT")],
    "content": content,
    "bodycontent": bodies,
    "user_mapping": [dict(user_key=pid, username=name, lower_username=name.lower(), aaid=pid) for pid, name, *_ in people[:-2]],
    "label": [dict(labelid=73001, name="launch", namespace="global")],
    "content_label": [dict(id=73101, labelid=73001, contentid=71001)],
    "content_permissions": [
        dict(permission_id=74000+i, permission_type="VIEW", content_id=71000+i,
             principal_type="USER", principal_id=user_id(2), creationdate=CREATED)
        for i in range(6)
    ],
    "spacepermissions": [dict(permid=75000, spaceid=SPACE, permtype="VIEWSPACE", permgroupname="confluence-users-northwind", active="true")],
    "spacerole_assignments": [dict(row_id=75001, space_id=SPACE, role_id=4, principal_type="USER", principal_id=user_id(1))],
}
with ZipFile(FIXTURES / "northwind-ops.zip", "w", compression=ZIP_DEFLATED) as archive:
    for name, rows in tables.items():
        info = ZipInfo(name + ".csv.gz", (2025, 11, 3, 0, 0, 0))
        archive.writestr(info, table(name, rows), compress_type=ZIP_DEFLATED)
    archive.writestr(ZipInfo("exportDescriptor.properties.gz", (2025, 11, 3, 0, 0, 0)),
                     "exportFormat=csv\nexportType=space\nsource=cloud\nspaceKey=OPS\ntimezoneId=America/Los_Angeles\nbackupAttachments=true\n")
