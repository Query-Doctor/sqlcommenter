package com.querydoctor.sqlcommenter.mybatis;

import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;

/** Statements in PurchaseMapper.xml, plus one in an annotation. */
public interface PurchaseMapper {
  Purchase findById(long id);

  Customer findCustomer(long id);

  /** {@code statementType="STATEMENT"}: the SQL goes through {@code Statement.execute}. */
  int countFrom(@Param("table") String table);

  /** {@code statementType="CALLABLE"}: a JDBC escape call, through {@code prepareCall}. */
  String customerName(@Param("id") long id);

  @Insert("insert into sqlc_customer (name) values (#{name})")
  @Options(useGeneratedKeys = true, keyProperty = "id")
  int insertCustomer(Customer customer);

  @Insert("insert into sqlc_customer (id, name) values (default, #{name})")
  @Options(useGeneratedKeys = true, keyProperty = "id", keyColumn = "id")
  int insertCustomerReturningId(Customer customer);
}
