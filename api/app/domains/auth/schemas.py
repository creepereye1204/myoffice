from __future__ import annotations

from pydantic import BaseModel


class Signup(BaseModel):
    username: str
    password: str
    name: str


class Login(BaseModel):
    username: str
    password: str


class GoogleExchange(BaseModel):
    code: str


class PasswordChange(BaseModel):
    old: str
    new: str


class NameChange(BaseModel):
    name: str
