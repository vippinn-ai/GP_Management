"""Durable, synthetic Windows printer qualification. No customer or payment data."""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from uuid import uuid4

def connect(path):
    db = sqlite3.connect(path, isolation_level=None, timeout=15)
    db.row_factory = sqlite3.Row
    db.execute("""CREATE TABLE IF NOT EXISTS jobs (
        job TEXT PRIMARY KEY, till TEXT NOT NULL, printer TEXT NOT NULL,
        kind TEXT NOT NULL, copy TEXT NOT NULL DEFAULT 'customer',
        state TEXT NOT NULL DEFAULT 'ready', reprint INTEGER NOT NULL DEFAULT 0)""")
    db.execute("""CREATE TABLE IF NOT EXISTS events (
        job TEXT, copy TEXT, action TEXT, note TEXT,
        at TEXT DEFAULT CURRENT_TIMESTAMP)""")
    return db

def submit(db, job, till, printer, kind):
    db.execute("BEGIN IMMEDIATE")
    try:
        db.execute("INSERT OR IGNORE INTO jobs(job,till,printer,kind) VALUES(?,?,?,?)",
                   (job,till,printer,kind))
        saved = db.execute("SELECT till,printer,kind FROM jobs WHERE job=?", (job,)).fetchone()
        if tuple(saved) != (till,printer,kind):
            raise ValueError("That job identifier is already bound to different inputs.")
        db.commit()
    except Exception:
        db.rollback()
        raise

def next_copy(db, printer):
    db.execute("BEGIN IMMEDIATE")
    try:
        row = db.execute("""SELECT * FROM jobs WHERE printer=? AND state!='done'
                            ORDER BY rowid LIMIT 1""", (printer,)).fetchone()
        if row and row["state"] != "ready":
            raise ValueError("Inspect the paper and spooler for job " + row["job"] + " before continuing.")
        if row:
            db.execute("UPDATE jobs SET state='dispatching' WHERE job=?", (row["job"],))
            event(db, row, "dispatch", "reprint" if row["reprint"] else "original")
        db.commit()
        return row
    except Exception:
        db.rollback()
        raise

def event(db, row, action, note):
    db.execute("INSERT INTO events(job,copy,action,note) VALUES(?,?,?,?)",
               (row["job"],row["copy"],action,note))

def outcome(db, job, copy, action, note):
    db.execute("BEGIN IMMEDIATE")
    try:
        row = db.execute("SELECT * FROM jobs WHERE job=?", (job,)).fetchone()
        if not row or row["copy"] != copy or row["state"] != "dispatching":
            raise ValueError("Inspect job status. This copy is not awaiting a dispatch outcome.")
        event(db, row, action, note)
        if action == "reprint":
            db.execute("UPDATE jobs SET state='ready',reprint=1 WHERE job=?", (job,))
        else:
            done = copy == "venue" or bool(db.execute("SELECT 1 FROM events WHERE job=? AND action='requested'", (job,)).fetchone())
            db.execute("UPDATE jobs SET state=?,copy=?,reprint=0 WHERE job=?",
                       ("done" if done else "ready",copy if done else "venue",job))
        db.commit()
    except Exception:
        db.rollback()
        raise

@contextmanager
def operator_lock(path):
    # Windows releases byte-range locks if the worker exits or the OS restarts.
    import msvcrt
    with open(str(path) + ".lock", "a+b") as handle:
        if handle.tell() == 0:
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        try:
            yield
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)

def missing_copy(db, job, copy, note):
    db.execute("BEGIN IMMEDIATE")
    try:
        row = db.execute("SELECT * FROM jobs WHERE job=? AND state='done'", (job,)).fetchone()
        if not row:
            raise ValueError("Only a completed spool submission can be recovered here.")
        retry = "reprint-" + uuid4().hex[:12]
        db.execute("INSERT INTO jobs(job,till,printer,kind,copy,state,reprint) VALUES(?,?,?,?,?,'ready',1)",
                   (retry,row["till"],row["printer"],row["kind"],copy))
        db.execute("INSERT INTO events(job,copy,action,note) VALUES(?,?,?,?)",
                   (retry,copy,"requested",job + " | " + note))
        db.commit()
    except Exception:
        db.rollback()
        raise

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--database", required=True, help="Persistent local DB on this Windows till")
    sub = p.add_subparsers(dest="action",required=True)
    add = sub.add_parser("submit")
    add.add_argument("job")
    add.add_argument("till",choices=("1","2","3"))
    add.add_argument("printer")
    add.add_argument("kind",choices=("bill","receipt"))
    run = sub.add_parser("dispatch")
    run.add_argument("printer")
    res = sub.add_parser("resolve")
    res.add_argument("job")
    res.add_argument("copy",choices=("customer","venue"))
    res.add_argument("decision",choices=("observed","reprint"))
    res.add_argument("note",help="Operator and reason after inspecting paper and Windows spooler")
    lost = sub.add_parser("missing-copy")
    lost.add_argument("job")
    lost.add_argument("copy",choices=("customer","venue"))
    lost.add_argument("note",help="Operator and reason after inspecting the printer and spooler")
    sub.add_parser("status")
    args = p.parse_args()
    db = connect(args.database)
    if args.action == "submit":
        submit(db,args.job,args.till,args.printer,args.kind)
    elif args.action in ("resolve","missing-copy"):
        if not args.note.strip():
            raise ValueError("Enter an operator and reason.")
        if os.name != "nt":
            raise ValueError("Inspect and resolve on the Windows printer host.")
        with operator_lock(args.database):
            if args.action == "resolve":
                outcome(db,args.job,args.copy,args.decision,args.note)
            else:
                missing_copy(db,args.job,args.copy,args.note)
    elif args.action == "status":
        for table in ("jobs","events"):
            for row in db.execute("SELECT * FROM " + table + " ORDER BY rowid"):
                print(dict(row))
    else:
        if os.name != "nt":
            raise ValueError("Dispatch requires the Windows host with the installed printer.")
        with operator_lock(args.database):
            while row := next_copy(db,args.printer):
                command = ["powershell.exe","-NoProfile","-NonInteractive","-File",
                           str(Path(__file__).with_name("print-pilot-copy.ps1").resolve()),
                           "-Job",row["job"],"-Printer",row["printer"],"-Kind",row["kind"],
                           "-Till",row["till"],"-Copy",row["copy"]]
                if row["reprint"]:
                    command.append("-Reprint")
                subprocess.run(command,check=True)
                outcome(db,row["job"],row["copy"],"spooled","Windows print call returned")

if __name__ == "__main__":
    try:
        main()
    except (ValueError,sqlite3.Error,OSError,subprocess.SubprocessError) as error:
        sys.exit(str(error))
